import { hexToBytes } from "viem";
import { describe, expect, it } from "vitest";
import { decodeNetlist, NetlistError } from "./codec";
import {
  type IllFormedVector,
  netlistBytes,
  TAP02_VECTORS,
  vectorNetlist,
  vectorResolver,
} from "./fixtures/tap02-vectors";
import type {
  Address,
  CircuitResolver,
  Element,
  Netlist,
  NetlistIssueCode,
  ResolvedCircuit,
} from "./types";
import { checkNetlist, checkNetlistBytes, signalCount } from "./well-formed";

const CPU0: Address = "0x839bdd6fa7a66416a609a735e11de5411b98574e";
const UNREGISTERED: Address = "0x00000000000000000000000000000000000000aa";
const FAKE_CPU: Address = "0x00000000000000000000000000000000000000bb";

/** netlist(1) on X Layer CPU #0, a 4-NAND XOR (read 2026-10-18). */
const XOR_1: ResolvedCircuit = {
  nIn: 2,
  nOut: 1,
  nState: 0,
  elements: decodeNetlist(
    hexToBytes("0x00000002000003000000020000040000000300000400000005000006"),
    2,
  ),
};

const resolveXor: CircuitResolver = (ref) =>
  ref.cpu.toLowerCase() === CPU0 && ref.id === 1n ? XOR_1 : undefined;

function codes(
  netlist: Netlist,
  resolve?: CircuitResolver,
): NetlistIssueCode[] {
  return checkNetlist(netlist, resolve).map((issue) => issue.code);
}

function ref(cpu: Address, id: bigint, ins: number[], nOuts: number): Element {
  return { op: "REF", cpu, id, nIns: ins.length, nOuts, ins };
}

/** Circuits on FAKE_CPU where circuit k REFs circuit k - 1 twice, doubling what it flattens to. */
function doublingResolver(
  base: ResolvedCircuit,
  levels: number,
): CircuitResolver {
  const circuits = new Map<bigint, ResolvedCircuit>([[1n, base]]);
  let nState = base.nState;
  for (let level = 2; level <= levels + 1; level++) {
    const id = BigInt(level);
    nState *= 2;
    const elements =
      base.nIn === 1
        ? [ref(FAKE_CPU, id - 1n, [2], 1), ref(FAKE_CPU, id - 1n, [3], 1)]
        : [ref(FAKE_CPU, id - 1n, [], 1), ref(FAKE_CPU, id - 1n, [], 1)];
    circuits.set(id, { nIn: base.nIn, nOut: 1, nState, elements });
  }
  return (target) =>
    target.cpu === FAKE_CPU ? circuits.get(target.id) : undefined;
}

/** The issue code TAP-02's reference reason corresponds to. */
function expectedCode(vector: IllFormedVector): NetlistIssueCode {
  const { reason } = vector;
  if (reason.startsWith("unknown opcode")) return "bad opcode";
  if (reason.startsWith("truncated record")) return "truncated record";
  const future = reason.match(
    /^signal \d+ referenced by element at (\d+) is not available$/,
  );
  if (future) {
    const firstOut = Number(future[1]);
    const element = elementProducing(vectorNetlist(vector), firstOut);
    return element?.op === "REF" ? "REF: future signal" : "NAND: future signal";
  }
  if (reason === "nIn/nOut out of range")
    return vector.nOut === 0 ? "no outputs" : "too many pins";
  if (reason === "too few signals for outputs")
    return "too few signals for outputs";
  if (reason === "REF arity does not match the target circuit")
    return "REF: pin mismatch";
  if (reason === "REF target is not a circuit of a registered processor")
    return "REF: unresolved";
  throw new Error(`no issue code is known for the reason "${reason}"`);
}

function elementProducing(
  netlist: Netlist,
  firstOut: number,
): Element | undefined {
  let next = 2 + netlist.nIn;
  for (const element of netlist.elements) {
    if (next === firstOut) return element;
    next += element.op === "REF" ? element.nOuts : 1;
  }
  return undefined;
}

describe("checkNetlist on TAP-02 vectors", () => {
  it.each(TAP02_VECTORS.valid)("accepts the valid $name netlist", (vector) => {
    // #given the vector and the circuits its REFs name
    const netlist = vectorNetlist(vector);
    // #when
    const issues = checkNetlist(netlist, vectorResolver(vector.refs));
    // #then
    expect(issues).toEqual([]);
  });

  it.each(TAP02_VECTORS.illFormed)("rejects $name ($reason)", (vector) => {
    // #given the reason the reference implementation gives
    const code = expectedCode(vector);
    // #when the bytes are decoded and, if they decode, checked
    let rejectedWith: NetlistIssueCode | undefined;
    try {
      rejectedWith = checkNetlist(
        vectorNetlist(vector),
        vectorResolver(vector.refs),
      )[0]?.code;
    } catch (error) {
      if (!(error instanceof NetlistError)) throw error;
      rejectedWith = error.code;
    }
    // #then the first issue is the matching processor revert
    expect(rejectedWith).toBe(code);
  });

  it("points the forward-reference issue at the offending element", () => {
    // #given NAND(2, 5) as element 0 of a 2-input circuit, whose first output is signal 4
    const vector = TAP02_VECTORS.illFormed.find(
      (candidate) => candidate.name === "nand_forward_reference",
    );
    if (!vector) throw new Error("missing nand_forward_reference vector");
    // #when
    const [issue] = checkNetlist(vectorNetlist(vector));
    // #then
    expect({ code: issue?.code, element: issue?.element }).toEqual({
      code: "NAND: future signal",
      element: 0,
    });
  });

  it("reports a REF it cannot resolve instead of assuming it is valid", () => {
    // #given ref_with_state checked without a resolver
    const vector = TAP02_VECTORS.valid.find(
      (candidate) => candidate.name === "ref_with_state",
    );
    if (!vector) throw new Error("missing ref_with_state vector");
    // #when
    const issues = checkNetlist(vectorNetlist(vector));
    // #then
    expect(issues.map(({ code, element }) => ({ code, element }))).toEqual([
      { code: "REF: unresolved", element: 1 },
    ]);
  });
});

describe("checkNetlist on X Layer XOR #1", () => {
  it("accepts the on-chain netlist", () => {
    // #given / #when / #then
    expect(checkNetlist(XOR_1)).toEqual([]);
  });

  it("accepts a parent that REFs it with matching pins", () => {
    // #given (a XOR b) XOR c built from two REFs to XOR #1
    const parent: Netlist = {
      nIn: 3,
      nOut: 1,
      elements: [ref(CPU0, 1n, [2, 3], 1), ref(CPU0, 1n, [5, 4], 1)],
    };
    // #when / #then
    expect(checkNetlist(parent, resolveXor)).toEqual([]);
  });

  it("matches REF targets case-insensitively", () => {
    // #given the checksummed form of the CPU #0 address
    const parent: Netlist = {
      nIn: 2,
      nOut: 1,
      elements: [
        ref("0x839bdD6fa7A66416A609A735e11DE5411B98574e", 1n, [2, 3], 1),
      ],
    };
    // #when / #then
    expect(checkNetlist(parent, resolveXor)).toEqual([]);
  });
});

/*
 * Each case below was sent to `tapeout` on X Layer processor 0x839bdD6f…574e as an eth_call with
 * value = TAPEOUT_FEE and a state-override balance (2026-10-18, nothing broadcast); `first` is the
 * revert it returned. The REF to 0x…aa reverted "REF: target not a registered CPU", which a
 * resolver that does not know the target reports as "REF: unresolved".
 */
describe("checkNetlist orders issues the way tapeout reverts", () => {
  it.each<{
    name: string;
    netlist: Netlist;
    first: NetlistIssueCode;
    all: NetlistIssueCode[];
  }>([
    {
      name: "nOut = 0 is checked before the pin limit",
      netlist: { nIn: 70_000, nOut: 0, elements: [{ op: "NAND", a: 2, b: 3 }] },
      first: "no outputs",
      all: ["no outputs", "too many pins"],
    },
    {
      name: "a future signal is found before too few outputs",
      netlist: { nIn: 2, nOut: 2, elements: [{ op: "NAND", a: 2, b: 5 }] },
      first: "NAND: future signal",
      all: ["NAND: future signal", "too few signals for outputs"],
    },
    {
      name: "LATCH ranges are checked after the record pass",
      netlist: {
        nIn: 2,
        nOut: 1,
        elements: [
          { op: "LATCH", d: 9 },
          { op: "NAND", a: 2, b: 5 },
        ],
      },
      first: "NAND: future signal",
      all: ["NAND: future signal", "LATCH d out of range"],
    },
    {
      name: "too few outputs is checked before LATCH ranges",
      netlist: { nIn: 2, nOut: 2, elements: [{ op: "LATCH", d: 9 }] },
      first: "too few signals for outputs",
      all: ["too few signals for outputs", "LATCH d out of range"],
    },
    {
      name: "REF targets are checked in the record pass, before too few outputs",
      netlist: { nIn: 2, nOut: 2, elements: [ref(UNREGISTERED, 1n, [2], 1)] },
      first: "REF: unresolved",
      all: ["REF: unresolved", "too few signals for outputs"],
    },
    {
      name: "a REF's future input is checked before its target",
      netlist: { nIn: 2, nOut: 1, elements: [ref(UNREGISTERED, 1n, [4], 1)] },
      first: "REF: future signal",
      all: ["REF: future signal", "REF: unresolved"],
    },
    {
      name: "a NAND may not read its own output",
      netlist: { nIn: 2, nOut: 1, elements: [{ op: "NAND", a: 4, b: 4 }] },
      first: "NAND: future signal",
      all: ["NAND: future signal"],
    },
    {
      name: "a REF may not read its own output",
      netlist: { nIn: 2, nOut: 1, elements: [ref(CPU0, 1n, [2, 4], 1)] },
      first: "REF: future signal",
      all: ["REF: future signal"],
    },
    {
      name: "REF pin counts must match the target's circuitInfo",
      netlist: { nIn: 2, nOut: 1, elements: [ref(CPU0, 1n, [2], 1)] },
      first: "REF: pin mismatch",
      all: ["REF: pin mismatch"],
    },
    {
      name: "an empty netlist has no signal for its output",
      netlist: { nIn: 1, nOut: 1, elements: [] },
      first: "too few signals for outputs",
      all: ["too few signals for outputs"],
    },
  ])("$name", ({ netlist, all }) => {
    // #given a netlist with the problems named
    // #when
    const found = codes(netlist, resolveXor);
    // #then issues[0] is the measured revert, followed by the rest in check order
    expect(found).toEqual(all);
  });
});

describe("checkNetlist with a resolver that loops", () => {
  /** What a look-alike contract can serve; no registered processor can store a REF cycle. */
  const looping = (
    elements: Element[],
    circuits: Record<string, Element[]>,
  ): { root: Netlist; resolve: CircuitResolver } => ({
    root: { nIn: 1, nOut: 1, elements },
    resolve: (target) => {
      const found =
        target.cpu === UNREGISTERED ? circuits[String(target.id)] : undefined;
      return found === undefined
        ? undefined
        : { nIn: 1, nOut: 1, nState: 0, elements: found };
    },
  });

  it.each([
    {
      name: "a circuit that REFs itself",
      ...looping([ref(UNREGISTERED, 1n, [2], 1)], {
        "1": [ref(UNREGISTERED, 1n, [2], 1)],
      }),
    },
    {
      name: "a child whose own child REFs itself",
      ...looping([ref(UNREGISTERED, 1n, [2], 1)], {
        "1": [ref(UNREGISTERED, 2n, [2], 1)],
        "2": [ref(UNREGISTERED, 2n, [2], 1)],
      }),
    },
  ])("reports $name as an unresolved REF instead of throwing", ({
    root,
    resolve,
  }) => {
    // #given / #when
    const issues = checkNetlist(root, resolve);
    // #then
    expect(issues.map(({ code, element }) => ({ code, element }))).toEqual([
      { code: "REF: unresolved", element: 0 },
    ]);
  });
});

/*
 * X Layer's tapeout checks nOut and the pin limits, then reads each record field only when the
 * check before it has passed (Circuits.tapeout and NetlistVM.analyze in the verified source of
 * implementation 0x977f…29B2). Every case was confirmed with an eth_call simulation of `tapeout`
 * on processor 0x839bdD6f…574e (value = TAPEOUT_FEE, balance override, nothing broadcast): cases 1
 * to 4 on 2026-10-18, and cases 5 to 7 on 2026-10-19, which returned Error("REF: future signal"),
 * Error("REF: target not a registered CPU") and Panic(0x32). `chain` is the revert each returned,
 * as checkNetlist names it.
 */
describe("checkNetlistBytes orders issues the way tapeout reads bytes", () => {
  const REF_HEADER = `02${"00".repeat(19)}aa${"00".repeat(7)}01`;

  it.each<{
    name: string;
    bytes: string;
    nIn: number;
    nOut: number;
    chain: NetlistIssueCode;
    all: NetlistIssueCode[];
  }>([
    {
      name: "a NAND cut off after a future a fails on a, not on the cut",
      bytes: "0100000400ffffff",
      nIn: 2,
      nOut: 1,
      chain: "NAND: future signal",
      all: ["NAND: future signal"],
    },
    {
      name: "a future signal is found before a bad opcode in a later record",
      bytes: "00000004000000ff",
      nIn: 1,
      nOut: 1,
      chain: "NAND: future signal",
      all: ["NAND: future signal", "bad opcode"],
    },
    {
      name: "nOut = 0 is checked before any record is read",
      bytes: "000000",
      nIn: 3,
      nOut: 0,
      chain: "no outputs",
      all: ["no outputs", "truncated record"],
    },
    {
      name: "nIn above 65,536 is a pin-limit revert, not an exception",
      bytes: "00000002000003",
      nIn: 65_537,
      nOut: 1,
      chain: "too many pins",
      all: ["too many pins"],
    },
    {
      name: "a REF cut off after a future input fails on that input",
      bytes: `${REF_HEADER}02010000090000`,
      nIn: 1,
      nOut: 1,
      chain: "REF: future signal",
      all: ["REF: future signal"],
    },
    {
      name: "a REF target is checked before the next record is read",
      bytes: `${REF_HEADER}0101000002ff`,
      nIn: 1,
      nOut: 1,
      chain: "REF: unresolved",
      all: ["REF: unresolved", "bad opcode"],
    },
    {
      name: "a NAND cut off after an a that exists is truncated",
      bytes: "0000000200",
      nIn: 2,
      nOut: 1,
      chain: "truncated record",
      all: ["truncated record"],
    },
  ])("$name", ({ bytes, nIn, nOut, chain, all }) => {
    // #given raw netlist bytes that may not decode
    const data = hexToBytes(`0x${bytes}`);
    // #when
    const found = checkNetlistBytes(data, nIn, nOut, resolveXor).map(
      (issue) => issue.code,
    );
    // #then issues[0] is tapeout's revert, followed by what was found before the pass stopped
    expect({ first: found[0], all: found }).toEqual({ first: chain, all });
  });

  it.each(
    TAP02_VECTORS.illFormed,
  )("rejects the TAP-02 $name vector with its revert reason", (vector) => {
    // #given / #when
    const [first] = checkNetlistBytes(
      netlistBytes(vector.netlist),
      vector.nIn,
      vector.nOut,
      vectorResolver(vector.refs),
    );
    // #then
    expect(first?.code).toBe(expectedCode(vector));
  });

  it.each(
    TAP02_VECTORS.valid,
  )("agrees with checkNetlist on the valid $name vector", (vector) => {
    // #given
    const resolve = vectorResolver(vector.refs);
    // #when
    const issues = checkNetlistBytes(
      netlistBytes(vector.netlist),
      vector.nIn,
      vector.nOut,
      resolve,
    );
    // #then
    expect(issues).toEqual(checkNetlist(vectorNetlist(vector), resolve));
  });

  it("locates a truncated record by element and byte offset", () => {
    // #given a NAND, then a LATCH cut after one byte of d
    const data = hexToBytes("0x00000002000003010000");
    // #when
    const [issue] = checkNetlistBytes(data, 2, 1);
    // #then
    expect(issue).toMatchObject({
      code: "truncated record",
      element: 1,
      offset: 8,
    });
  });
});

describe("checkNetlist size limits", () => {
  it("rejects a circuit that flattens to more than 2^32 - 1 gates", () => {
    // #given 33 levels of REF doubling over one NAND: 2^33 gates from a 62-byte netlist
    const resolve = doublingResolver(
      { nIn: 1, nOut: 1, nState: 0, elements: [{ op: "NAND", a: 2, b: 2 }] },
      33,
    );
    const top = resolve({ cpu: FAKE_CPU, id: 34n });
    if (!top) throw new Error("doubling chain is incomplete");
    // #when
    const found = codes(top, resolve);
    // #then
    expect(found).toEqual(["size overflow"]);
  });

  it("rejects a REF to a circuit with more than 2^24 state bits", () => {
    // #given 25 levels of REF doubling over one self-feeding LATCH: 2^25 state bits
    const resolve = doublingResolver(
      { nIn: 0, nOut: 1, nState: 1, elements: [{ op: "LATCH", d: 2 }] },
      25,
    );
    const parent: Netlist = {
      nIn: 0,
      nOut: 1,
      elements: [ref(FAKE_CPU, 26n, [], 1)],
    };
    // #when
    const issues = checkNetlist(parent, resolve);
    // #then the REF itself is flagged first, then the total
    expect(issues.map(({ code, element }) => ({ code, element }))).toEqual([
      { code: "size overflow", element: 0 },
      { code: "size overflow", element: undefined },
    ]);
  });

  it("rejects more than 2^24 signals, which tapeout leaves to tools", () => {
    // #given 65,794 REFs to a 255-output circuit: 2 + 255 × 65,794 = 16,777,472 signals
    const wide: ResolvedCircuit = {
      nIn: 0,
      nOut: 255,
      nState: 0,
      elements: Array.from(
        { length: 255 },
        (): Element => ({ op: "NAND", a: 0, b: 1 }),
      ),
    };
    const resolve: CircuitResolver = (target) =>
      target.cpu === FAKE_CPU && target.id === 1n ? wide : undefined;
    const parent: Netlist = {
      nIn: 0,
      nOut: 1,
      elements: Array.from({ length: 65_794 }, () =>
        ref(FAKE_CPU, 1n, [], 255),
      ),
    };
    // #when
    const found = codes(parent, resolve);
    // #then
    expect(found).toEqual(["too many signals"]);
  });
});

describe("signalCount", () => {
  it.each([
    {
      name: "XOR #1: 2 constants, 2 inputs, 4 NANDs",
      netlist: XOR_1,
      count: 8,
    },
    {
      name: "a REF adds nOuts signals",
      netlist: {
        nIn: 1,
        nOut: 1,
        elements: [ref(FAKE_CPU, 1n, [2], 3), { op: "LATCH", d: 3 }],
      } satisfies Netlist,
      count: 7,
    },
  ])("$name", ({ netlist, count }) => {
    // #given / #when / #then
    expect(signalCount(netlist)).toBe(count);
  });

  it("counts the ref_with_state vector", () => {
    // #given LATCH, REF (1 output), NAND on one input
    const vector = TAP02_VECTORS.valid.find(
      (candidate) => candidate.name === "ref_with_state",
    );
    if (!vector) throw new Error("missing ref_with_state vector");
    // #when
    const count = signalCount({
      nIn: vector.nIn,
      nOut: vector.nOut,
      elements: decodeNetlist(netlistBytes(vector.netlist), vector.nIn),
    });
    // #then
    expect(count).toBe(6);
  });
});
