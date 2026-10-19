import { hexToBytes } from "viem";
import { describe, expect, it } from "vitest";
import { decodeNetlist, NetlistError } from "./codec";
import {
  beat,
  circuitStats,
  DEFAULT_EVAL_LIMITS,
  evaluateCombinational,
  truthTable,
} from "./evaluate";
import { EvaluationError } from "./evaluation-error";
import {
  hex,
  TAP02_VECTORS,
  type ValidVector,
  vectorNetlist,
  vectorResolver,
} from "./fixtures/tap02-vectors";
import { indexToBits, packBits, unpackBits } from "./packing";
import type {
  Address,
  Bit,
  CircuitResolver,
  Element,
  Netlist,
  ResolvedCircuit,
} from "./types";

const CPU0: Address = "0x839bdd6fa7a66416a609a735e11de5411b98574e";
const FAKE_CPU: Address = "0x00000000000000000000000000000000000000bb";
const noRefs: CircuitResolver = () => undefined;

/** netlist(1) on X Layer CPU #0; its circuitInfo is (nIn 2, nOut 1, nState 0, gateCount 4) (read 2026-10-18). */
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

/** Gate counts by NAND/LATCH record, flattened through REFs: popcount8_3151 is 55 NANDs (TAP-02), toggle 1 LATCH + 4 NAND. */
const EXPECTED_GATES: Record<string, number> = {
  nand: 1,
  constants: 2,
  popcount8_3151: 55,
  toggle: 5,
  ref_with_state: 7,
};

function ref(cpu: Address, id: bigint, ins: number[], nOuts: number): Element {
  return { op: "REF", cpu, id, nIns: ins.length, nOuts, ins };
}

function caught(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to throw");
}

const combinational = TAP02_VECTORS.valid.filter(
  (
    vector,
  ): vector is ValidVector & {
    truthTable: NonNullable<ValidVector["truthTable"]>;
  } => !!vector.truthTable,
);
const sequential = TAP02_VECTORS.valid.filter(
  (
    vector,
  ): vector is ValidVector & { beats: NonNullable<ValidVector["beats"]> } =>
    !!vector.beats,
);

describe("truthTable on TAP-02 vectors", () => {
  it("covers every combinational vector", () => {
    // #given / #when / #then
    expect(combinational.map((vector) => vector.name)).toEqual([
      "nand",
      "constants",
      "popcount8_3151",
    ]);
  });

  it.each(combinational)("matches every row of $name", (vector) => {
    // #given the expected outputs, row i holding the inputs that pack to i
    const expected = vector.truthTable.map((row, index) => {
      if (row.inputs !== packBits(indexToBits(index, vector.nIn)).slice(2)) {
        throw new Error(
          `row ${index} of ${vector.name} is not in packed-input order`,
        );
      }
      return unpackBits(hex(row.outputs), vector.nOut);
    });
    // #when
    const table = truthTable(
      vectorNetlist(vector),
      vectorResolver(vector.refs),
    );
    // #then
    expect(table).toEqual(expected);
  });
});

describe("beat on TAP-02 vectors", () => {
  it("covers every sequential vector", () => {
    // #given / #when / #then
    expect(sequential.map((vector) => vector.name)).toEqual([
      "toggle",
      "ref_with_state",
    ]);
  });

  it.each(
    sequential,
  )("replays the $name beats from all-zero state", (vector) => {
    // #given the vector's netlist, the circuits its REFs name, and all-zero state
    const netlist = vectorNetlist(vector);
    const resolve = vectorResolver(vector.refs);
    let state: Bit[] = Array.from({ length: vector.nState }, (): Bit => 0);
    // #when each beat runs on the state the previous one left
    const replay = vector.beats.map((step) => {
      const result = beat(
        netlist,
        state,
        unpackBits(hex(step.inputs), vector.nIn),
        resolve,
      );
      const observed = {
        state: packBits(state),
        newState: packBits(result.newState),
        outputs: packBits(result.outputs),
      };
      state = result.newState;
      return observed;
    });
    // #then
    expect(replay).toEqual(
      vector.beats.map((step) => ({
        state: hex(step.state),
        newState: hex(step.newState),
        outputs: hex(step.outputs),
      })),
    );
  });
});

describe("circuitStats", () => {
  it.each(TAP02_VECTORS.valid)("flattens $name like circuitInfo", (vector) => {
    // #given
    const netlist = vectorNetlist(vector);
    // #when
    const stats = circuitStats(netlist, vectorResolver(vector.refs));
    // #then
    expect(stats).toEqual({
      nState: vector.nState,
      gateCount: EXPECTED_GATES[vector.name],
    });
  });

  it("counts a REF'd circuit's gates every time it is used", () => {
    // #given two REFs to the 4-gate XOR; cerebr-TAPEOUT.md §4 reports gateCount 8 for this shape
    const parent: Netlist = {
      nIn: 3,
      nOut: 1,
      elements: [ref(CPU0, 1n, [2, 3], 1), ref(CPU0, 1n, [5, 4], 1)],
    };
    // #when / #then
    expect(circuitStats(parent, resolveXor)).toEqual({
      nState: 0,
      gateCount: 8,
    });
  });

  it("throws UNRESOLVED_REF for a target the resolver does not know", () => {
    // #given
    const parent: Netlist = {
      nIn: 2,
      nOut: 1,
      elements: [ref(FAKE_CPU, 7n, [2, 3], 1)],
    };
    // #when
    const error = caught(() => circuitStats(parent, noRefs));
    // #then
    expect(error).toMatchObject({
      code: "UNRESOLVED_REF",
      ref: { cpu: FAKE_CPU, id: 7n },
    });
  });
});

describe("X Layer XOR #1", () => {
  it("has the truth table of XOR", () => {
    // #given / #when / #then
    expect(truthTable(XOR_1, noRefs)).toEqual([[0], [1], [1], [0]]);
  });

  it("flattens to circuitInfo's nState 0 and gateCount 4", () => {
    // #given / #when / #then
    expect(circuitStats(XOR_1, noRefs)).toEqual({ nState: 0, gateCount: 4 });
  });

  it("composes through REF: two XOR #1s make 3-input parity", () => {
    // #given (a XOR b) XOR c
    const parity: Netlist = {
      nIn: 3,
      nOut: 1,
      elements: [ref(CPU0, 1n, [2, 3], 1), ref(CPU0, 1n, [5, 4], 1)],
    };
    // #when
    const table = truthTable(parity, resolveXor);
    // #then
    expect(table).toEqual(
      Array.from({ length: 8 }, (_, index) => [
        indexToBits(index, 3).reduce<number>((sum, bit) => sum + bit, 0) % 2,
      ]),
    );
  });
});

describe("evaluateCombinational", () => {
  it("returns eval's outputs for a combinational circuit", () => {
    // #given / #when / #then
    expect(evaluateCombinational(XOR_1, [1, 0], noRefs)).toEqual([1]);
  });

  it("refuses a stateful circuit with the processor's revert reason", () => {
    // #given the toggle vector, which has one LATCH
    const toggle = TAP02_VECTORS.valid.find(
      (vector) => vector.name === "toggle",
    );
    if (!toggle) throw new Error("missing toggle vector");
    // #when
    const error = caught(() =>
      evaluateCombinational(vectorNetlist(toggle), [1], noRefs),
    );
    // #then
    expect(error).toMatchObject({
      code: "STATEFUL",
      message: expect.stringContaining("has latch: use step"),
    });
  });

  it("refuses inputs of the wrong length", () => {
    // #given / #when
    const error = caught(() => evaluateCombinational(XOR_1, [1], noRefs));
    // #then
    expect(error).toMatchObject({ code: "INVALID_ARGUMENT" });
  });
});

describe("truthTable limits", () => {
  it("refuses a stateful circuit like eval does", () => {
    // #given ref_with_state, stateful through its LATCH and its REF
    const vector = TAP02_VECTORS.valid.find(
      (candidate) => candidate.name === "ref_with_state",
    );
    if (!vector) throw new Error("missing ref_with_state vector");
    // #when
    const error = caught(() =>
      truthTable(vectorNetlist(vector), vectorResolver(vector.refs)),
    );
    // #then
    expect(error).toMatchObject({
      code: "STATEFUL",
      message: expect.stringContaining("has latch: use step"),
    });
  });

  it("refuses more than 16 inputs", () => {
    // #given a 17-input circuit
    const wide: Netlist = {
      nIn: 17,
      nOut: 1,
      elements: [{ op: "NAND", a: 2, b: 3 }],
    };
    // #when
    const error = caught(() => truthTable(wide, noRefs));
    // #then
    expect(error).toMatchObject({ code: "INVALID_ARGUMENT" });
  });
});

describe("beat", () => {
  it("rejects state of the wrong length", () => {
    // #given the toggle circuit, which keeps one state bit
    const toggle = TAP02_VECTORS.valid.find(
      (vector) => vector.name === "toggle",
    );
    if (!toggle) throw new Error("missing toggle vector");
    // #when
    const error = caught(() => beat(vectorNetlist(toggle), [], [1], noRefs));
    // #then
    expect(error).toMatchObject({ code: "INVALID_ARGUMENT" });
  });

  it("throws UNRESOLVED_REF naming the missing target", () => {
    // #given
    const parent: Netlist = {
      nIn: 2,
      nOut: 1,
      elements: [ref(FAKE_CPU, 3n, [2, 3], 1)],
    };
    // #when
    const error = caught(() => beat(parent, [], [0, 1], noRefs));
    // #then
    expect(error).toBeInstanceOf(EvaluationError);
    expect(error).toMatchObject({
      code: "UNRESOLVED_REF",
      ref: { cpu: FAKE_CPU, id: 3n },
    });
  });

  it.each<{ name: string; netlist: Netlist; code: string }>([
    {
      name: "a NAND reading a future signal",
      netlist: { nIn: 2, nOut: 1, elements: [{ op: "NAND", a: 2, b: 4 }] },
      code: "NAND: future signal",
    },
    {
      name: "a LATCH past the last signal",
      netlist: { nIn: 1, nOut: 1, elements: [{ op: "LATCH", d: 4 }] },
      code: "LATCH d out of range",
    },
    {
      name: "no element for the output",
      netlist: { nIn: 1, nOut: 1, elements: [] },
      code: "too few signals for outputs",
    },
    {
      name: "zero outputs",
      netlist: { nIn: 1, nOut: 0, elements: [{ op: "NAND", a: 2, b: 2 }] },
      code: "no outputs",
    },
    {
      name: "REF pins that do not match",
      netlist: { nIn: 2, nOut: 1, elements: [ref(CPU0, 1n, [2], 1)] },
      code: "REF: pin mismatch",
    },
  ])("rejects $name with NetlistError", ({ netlist, code }) => {
    // #given an ill-formed netlist
    // #when
    const error = caught(() =>
      beat(
        netlist,
        [],
        Array.from({ length: netlist.nIn }, (): Bit => 0),
        resolveXor,
      ),
    );
    // #then
    expect(error).toBeInstanceOf(NetlistError);
    expect(error).toMatchObject({ code });
  });

  it("keeps a REF'd circuit's state in its contiguous block", () => {
    // #given two REFs to toggle around a LATCH: state bits [toggle A, LATCH, toggle B]
    const toggleVector = TAP02_VECTORS.valid.find(
      (vector) => vector.name === "toggle",
    );
    if (!toggleVector) throw new Error("missing toggle vector");
    const toggle: ResolvedCircuit = {
      ...vectorNetlist(toggleVector),
      nState: 1,
    };
    const resolve: CircuitResolver = (target) =>
      target.cpu === FAKE_CPU && target.id === 1n ? toggle : undefined;
    const netlist: Netlist = {
      nIn: 1,
      nOut: 1,
      elements: [
        ref(FAKE_CPU, 1n, [2], 1),
        { op: "LATCH", d: 3 },
        ref(FAKE_CPU, 1n, [1], 1),
      ],
    };
    // #when
    const result = beat(netlist, [0, 0, 1], [1], resolve);
    // #then toggle A flips to 1, the LATCH samples toggle A's output 1, toggle B (enable = 1) flips back to 0
    expect(result).toEqual({ newState: [1, 1, 0], outputs: [0] });
  });
});

describe("EvalLimits", () => {
  const chain = (
    depth: number,
  ): { netlist: Netlist; resolve: CircuitResolver } => {
    const circuits = new Map<bigint, ResolvedCircuit>([
      [
        0n,
        { nIn: 1, nOut: 1, nState: 0, elements: [{ op: "NAND", a: 2, b: 2 }] },
      ],
    ]);
    for (let level = 1n; level < BigInt(depth); level++) {
      circuits.set(level, {
        nIn: 1,
        nOut: 1,
        nState: 0,
        elements: [ref(FAKE_CPU, level - 1n, [2], 1)],
      });
    }
    const resolve: CircuitResolver = (target) =>
      target.cpu === FAKE_CPU ? circuits.get(target.id) : undefined;
    return {
      netlist: {
        nIn: 1,
        nOut: 1,
        elements: [ref(FAKE_CPU, BigInt(depth) - 1n, [2], 1)],
      },
      resolve,
    };
  };

  it("defaults to depth 32 and 200,000 gates", () => {
    // #given / #when / #then
    expect(DEFAULT_EVAL_LIMITS).toEqual({ maxDepth: 32, maxGates: 200_000 });
  });

  it("evaluates REF nesting up to maxDepth", () => {
    // #given 32 nested REFs ending in a NOT
    const { netlist, resolve } = chain(32);
    // #when / #then
    expect(beat(netlist, [], [1], resolve).outputs).toEqual([0]);
  });

  it("throws DEPTH_LIMIT beyond maxDepth", () => {
    // #given 33 nested REFs
    const { netlist, resolve } = chain(33);
    // #when
    const error = caught(() => beat(netlist, [], [1], resolve));
    // #then
    expect(error).toMatchObject({ code: "DEPTH_LIMIT" });
  });

  it("throws DEPTH_LIMIT for a resolver that loops instead of recursing forever", () => {
    // #given a circuit that REFs itself, which the chain cannot store
    const loop: ResolvedCircuit = {
      nIn: 1,
      nOut: 1,
      nState: 0,
      elements: [ref(FAKE_CPU, 1n, [2], 1)],
    };
    const resolve: CircuitResolver = () => loop;
    // #when
    const errors = [
      caught(() => beat(loop, [], [0], resolve)),
      caught(() => circuitStats(loop, resolve)),
    ];
    // #then
    expect(errors).toMatchObject([
      { code: "DEPTH_LIMIT" },
      { code: "DEPTH_LIMIT" },
    ]);
  });

  it("throws GATE_LIMIT before expanding a REF tree that is too large", () => {
    // #given 20 levels of REF doubling over a NOT: 2^20 gates
    const circuits = new Map<bigint, ResolvedCircuit>([
      [
        0n,
        { nIn: 1, nOut: 1, nState: 0, elements: [{ op: "NAND", a: 2, b: 2 }] },
      ],
    ]);
    for (let level = 1n; level <= 20n; level++) {
      circuits.set(level, {
        nIn: 1,
        nOut: 1,
        nState: 0,
        elements: [
          ref(FAKE_CPU, level - 1n, [2], 1),
          ref(FAKE_CPU, level - 1n, [3], 1),
        ],
      });
    }
    const resolve: CircuitResolver = (target) =>
      target.cpu === FAKE_CPU ? circuits.get(target.id) : undefined;
    const top = circuits.get(20n);
    if (!top) throw new Error("missing top circuit");
    // #when
    const error = caught(() => beat(top, [], [1], resolve));
    // #then
    expect(error).toMatchObject({ code: "GATE_LIMIT" });
  });

  it("applies a caller's gate limit exactly", () => {
    // #given XOR #1, which has 4 gates
    // #when
    const atLimit = beat(XOR_1, [], [1, 1], noRefs, {
      maxDepth: 0,
      maxGates: 4,
    });
    const overLimit = caught(() =>
      beat(XOR_1, [], [1, 1], noRefs, { maxDepth: 0, maxGates: 3 }),
    );
    // #then
    expect({ atLimit: atLimit.outputs, overLimit }).toMatchObject({
      atLimit: [0],
      overLimit: { code: "GATE_LIMIT" },
    });
  });

  it("checks REF depth again where an already compiled circuit is reused deeper", () => {
    // #given circuit 1 (a REF to a NOT) used directly, then again inside a wrapper one level down
    const { resolve } = chain(2);
    const wrapper: ResolvedCircuit = {
      nIn: 1,
      nOut: 1,
      nState: 0,
      elements: [ref(FAKE_CPU, 1n, [2], 1)],
    };
    const nested: CircuitResolver = (target) =>
      target.cpu === FAKE_CPU && target.id === 50n ? wrapper : resolve(target);
    const netlist: Netlist = {
      nIn: 1,
      nOut: 1,
      elements: [ref(FAKE_CPU, 1n, [2], 1), ref(FAKE_CPU, 50n, [3], 1)],
    };
    // #when
    const error = caught(() =>
      beat(netlist, [], [1], nested, { maxDepth: 2, maxGates: 100 }),
    );
    const allowed = beat(netlist, [], [1], nested, {
      maxDepth: 3,
      maxGates: 100,
    });
    // #then the NOT sits at depth 2 the first time and depth 3 the second, so maxDepth 2 fails and 3 passes
    expect({ error, outputs: allowed.outputs }).toMatchObject({
      error: { code: "DEPTH_LIMIT" },
      outputs: [1],
    });
  });

  it("counts every use of a compiled circuit against maxGates", () => {
    // #given three REFs to XOR #1: 12 gates
    const parent: Netlist = {
      nIn: 2,
      nOut: 1,
      elements: [
        ref(CPU0, 1n, [2, 3], 1),
        ref(CPU0, 1n, [2, 4], 1),
        ref(CPU0, 1n, [4, 5], 1),
      ],
    };
    // #when
    const atLimit = beat(parent, [], [1, 0], resolveXor, {
      maxDepth: 1,
      maxGates: 12,
    });
    const overLimit = caught(() =>
      beat(parent, [], [1, 0], resolveXor, { maxDepth: 1, maxGates: 11 }),
    );
    // #then s4 = 1 XOR 0 = 1, s5 = 1 XOR s4 = 0, and the output s4 XOR s5 = 1
    expect({ atLimit: atLimit.outputs, overLimit }).toMatchObject({
      atLimit: [1],
      overLimit: { code: "GATE_LIMIT" },
    });
  });
});

describe("REF expansion cost (TAP-02 §7.1)", () => {
  const WIDTH = 255;
  const allOnes = Array.from({ length: WIDTH }, (): Bit => 1);

  /**
   * L0 is one NAND, Lk (k = 1 … 29) is one REF to L(k-1) passing all 255 inputs, M is 256 REFs to
   * L29, and the root is `copies` REFs to M: 256 × copies gates at REF depth 31, from 31 circuits.
   */
  function wideTree(copies: number): {
    netlist: Netlist;
    resolve: CircuitResolver;
    lookups: () => number;
  } {
    const ins = Array.from({ length: WIDTH }, (_, i) => 2 + i);
    const refTo = (id: bigint): Element => ref(FAKE_CPU, id, ins, 1);
    const circuits = new Map<bigint, ResolvedCircuit>([
      [
        0n,
        {
          nIn: WIDTH,
          nOut: 1,
          nState: 0,
          elements: [{ op: "NAND", a: 2, b: 2 }],
        },
      ],
    ]);
    for (let level = 1n; level <= 29n; level++) {
      circuits.set(level, {
        nIn: WIDTH,
        nOut: 1,
        nState: 0,
        elements: [refTo(level - 1n)],
      });
    }
    circuits.set(100n, {
      nIn: WIDTH,
      nOut: 1,
      nState: 0,
      elements: Array.from({ length: 256 }, () => refTo(29n)),
    });
    let lookups = 0;
    const resolve: CircuitResolver = (target) => {
      lookups += 1;
      return target.cpu === FAKE_CPU ? circuits.get(target.id) : undefined;
    };
    return {
      netlist: {
        nIn: WIDTH,
        nOut: 1,
        elements: Array.from({ length: copies }, () => refTo(100n)),
      },
      resolve,
      lookups: () => lookups,
    };
  }

  it("compiles each distinct REF target once, however often it is used", () => {
    // #given 2 REFs to M: 512 uses of L29, 14,848 of L0 … L28
    const { netlist, resolve, lookups } = wideTree(2);
    // #when
    const { outputs } = beat(netlist, [], allOnes, resolve);
    // #then NOT(input 0) = 0, after one lookup per circuit (L0 … L29 and M)
    expect({ outputs, lookups: lookups() }).toEqual({
      outputs: [0],
      lookups: 31,
    });
  });

  it("spends under 20 µs of CPU per flattened gate on a 255-wide, 31-deep REF tree", () => {
    // #given 32 REFs to M: 8,192 gates, well inside DEFAULT_EVAL_LIMITS
    const { netlist, resolve } = wideTree(32);
    // #when
    const start = process.cpuUsage();
    beat(netlist, [], allOnes, resolve);
    const used = process.cpuUsage(start);
    // #then
    expect((used.user + used.system) / 8_192).toBeLessThan(20);
  });
});
