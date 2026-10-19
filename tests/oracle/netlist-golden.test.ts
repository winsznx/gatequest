/**
 * @gatequest/tapeout against fixed, independently known bytes: the X Layer XOR
 * read from chain, TAP-02 bit packing examples, hand-encoded REF records and
 * the TAP-02 conformance vectors.
 */
import { describe, expect, it } from "vitest";
import type { Bit } from "./boolean-oracle";
import {
  enumerateRows,
  formatRow,
  ORACLE,
  packLsbFirst,
  popcount,
  rowIndex,
  unpackLsbFirst,
  xor,
} from "./boolean-oracle";
import { X_LAYER_XOR_1 } from "./chain-facts";
import { XOR_1_CHILD, XOR_FOUR_NAND } from "./fixtures";
import { bytesToHex, concatHex, hexToBytes } from "./hex";
import { keccak256 } from "./keccak256";
import { caseSeed, createRng } from "./prng";
import {
  type CircuitResolver,
  compileOrThrow,
  type Element,
  type Netlist,
  NO_CHILDREN,
  normalizeElements,
  type ResolvedCircuit,
  tapeout,
} from "./subjects";
import {
  TAP02_CONSTANTS,
  TAP02_ILL_FORMED,
  TAP02_NAND,
  TAP02_PACKING_EDGE_CASES,
  TAP02_PLACEHOLDER_CPU,
  TAP02_POPCOUNT8,
  TAP02_REF_WITH_STATE,
  TAP02_TOGGLE,
} from "./tap02-vectors";

function resolverOf(
  entries: readonly { cpu: string; id: bigint; circuit: ResolvedCircuit }[],
): CircuitResolver {
  return (ref) =>
    entries.find(
      (entry) =>
        entry.cpu.toLowerCase() === ref.cpu.toLowerCase() &&
        entry.id === ref.id,
    )?.circuit;
}

function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to throw, but it returned");
}

const XOR_1_NETLIST: Netlist = {
  nIn: 2,
  nOut: 1,
  elements: XOR_1_CHILD.elements,
};
const XOR_1_RESOLVED: ResolvedCircuit = { ...XOR_1_NETLIST, nState: 0 };
const RESOLVE_XOR_1 = resolverOf([
  { cpu: X_LAYER_XOR_1.cpu, id: X_LAYER_XOR_1.id, circuit: XOR_1_RESOLVED },
]);

describe("X Layer OnlyTestXLayer #1, read on 2026-10-18", () => {
  const bytes = hexToBytes(X_LAYER_XOR_1.netlist);

  it("decodes to the four NAND records read by hand and re-encodes byte for byte", () => {
    // #when
    const decoded = tapeout.decodeNetlist(bytes, X_LAYER_XOR_1.circuitInfo.nIn);

    // #then
    expect(normalizeElements(decoded)).toEqual(XOR_1_CHILD.elements);
    expect(bytesToHex(tapeout.encodeNetlist(decoded))).toBe(
      X_LAYER_XOR_1.netlist,
    );
  });

  it("is well-formed and matches circuitInfo (nIn 2, nOut 1, nState 0, gateCount 4)", () => {
    // #when
    const issues = tapeout.checkNetlist(XOR_1_NETLIST);
    const { nState, gateCount } = tapeout.circuitStats(
      XOR_1_NETLIST,
      NO_CHILDREN,
    );

    // #then
    expect(issues).toEqual([]);
    expect(tapeout.signalCount(XOR_1_NETLIST)).toBe(2 + 2 + 4);
    expect({ nState, gateCount }).toEqual({
      nState: X_LAYER_XOR_1.circuitInfo.nState,
      gateCount: X_LAYER_XOR_1.circuitInfo.gateCount,
    });
  });

  it("evaluates to the outputs eval returned on chain, which are XOR of the inputs", () => {
    for (const { packedInput, packedOutput } of X_LAYER_XOR_1.eval) {
      // #given
      const inputs = unpackLsbFirst(packedInput, 2);
      const where = `eval(1, ${packedInput})`;

      // #when
      const outputs = tapeout.evaluateCombinational(
        XOR_1_NETLIST,
        inputs,
        NO_CHILDREN,
      );
      const beat = tapeout.beat(XOR_1_NETLIST, [], inputs, NO_CHILDREN);

      // #then
      expect(packLsbFirst(outputs), `${where}: evaluateCombinational`).toBe(
        packedOutput,
      );
      expect(outputs, `${where}: oracle XOR`).toEqual(
        ORACLE.XOR.evaluate(inputs),
      );
      expect(beat, `${where}: beat`).toEqual({ newState: [], outputs });
    }
    expect(tapeout.truthTable(XOR_1_NETLIST, NO_CHILDREN)).toEqual([
      [0],
      [1],
      [1],
      [0],
    ]);
  });

  it("hashes to keccak256 of the netlist bytes", () => {
    expect(tapeout.netlistDigest(bytes).toLowerCase()).toBe(keccak256(bytes));
  });

  it("is what logic.compile emits for the four-NAND XOR fixture, byte for byte", () => {
    // #when
    const compiled = compileOrThrow(XOR_FOUR_NAND.circuit, XOR_FOUR_NAND.name);

    // #then
    expect(compiled.bytes.toLowerCase()).toBe(X_LAYER_XOR_1.netlist);
    expect(compiled.digest.toLowerCase()).toBe(keccak256(bytes));
    expect(compiled.bufferedOutputs).toBe(0);
  });
});

describe("TAP-02 §5 bit packing", () => {
  it("puts input 0 in the lowest bit: A=1,B=1 is 0x03, A=1,B=0 is 0x01, A=0,B=1 is 0x02", () => {
    expect(tapeout.packBits([1, 1]).toLowerCase()).toBe("0x03");
    expect(tapeout.packBits([1, 0]).toLowerCase()).toBe("0x01");
    expect(tapeout.packBits([0, 1]).toLowerCase()).toBe("0x02");
  });

  it("uses exactly ceil(n / 8) bytes: 9 bits take 2 bytes and no bits take none", () => {
    expect(tapeout.packBits([1, 1, 0, 1, 0, 0, 0, 0, 1]).toLowerCase()).toBe(
      "0x0b01",
    );
    expect(tapeout.packBits([0, 0, 0, 0, 0, 0, 0, 0, 0])).toBe("0x0000");
    expect(tapeout.packBits([])).toBe("0x");
  });

  it("reads missing bytes as zero, so unpacking 0x gives all zeros", () => {
    expect(tapeout.unpackBits("0x", 5)).toEqual([0, 0, 0, 0, 0]);
    expect(tapeout.unpackBits(new Uint8Array(), 3)).toEqual([0, 0, 0]);
    expect(tapeout.unpackBits("0x01", 10)).toEqual([
      1, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
  });

  it.each(TAP02_PACKING_EDGE_CASES)("reads '$case' input like the contracts", ({
    inputs,
    outputs,
  }) => {
    // #given
    const netlist: Netlist = {
      nIn: TAP02_NAND.nIn,
      nOut: TAP02_NAND.nOut,
      elements: tapeout.decodeNetlist(
        hexToBytes(TAP02_NAND.netlist),
        TAP02_NAND.nIn,
      ),
    };

    // #when
    const result = tapeout.evaluateCombinational(
      netlist,
      tapeout.unpackBits(inputs, 2),
      NO_CHILDREN,
    );

    // #then
    expect(tapeout.packBits(result).toLowerCase()).toBe(outputs);
    expect(tapeout.unpackBits(hexToBytes(inputs), 2)).toEqual(
      unpackLsbFirst(inputs, 2),
    );
  });

  it("agrees with the oracle packer on seeded random vectors, with padding and extra bytes ignored", () => {
    for (let caseIndex = 0; caseIndex < 200; caseIndex++) {
      // #given
      const rng = createRng(caseSeed(0x5e7, caseIndex));
      const bits = Array.from(
        { length: rng.int(0, 40) },
        (): Bit => (rng.chance(0.5) ? 1 : 0),
      );
      const oracle = packLsbFirst(bits);
      const where = `${bits.length} bits ${bits.join("")}`;

      // #when
      const packed = tapeout.packBits(bits);

      // #then
      expect(packed.toLowerCase(), where).toBe(oracle);
      expect(tapeout.unpackBits(packed, bits.length), where).toEqual(bits);
      expect(
        tapeout.unpackBits(`${oracle}ff`, bits.length),
        `${where} + extra byte`,
      ).toEqual(bits);
      expect(
        tapeout.unpackBits(hexToBytes(oracle), bits.length + 3),
        `${where} read past the end`,
      ).toEqual([...bits, 0, 0, 0]);
    }
  });

  it("orders rows LSB-first in indexToBits and bitsToIndex", () => {
    for (const n of [0, 1, 2, 3, 8, 10]) {
      enumerateRows(n).forEach((row, index) => {
        expect(
          tapeout.indexToBits(index, n),
          `indexToBits(${index}, ${n})`,
        ).toEqual(row);
        expect(tapeout.bitsToIndex(row), `bitsToIndex(${row.join("")})`).toBe(
          rowIndex(row),
        );
      });
    }
  });
});

describe("hand-encoded REF records", () => {
  const WIDE_ID = 0x0123456789abcdefn;
  const records = concatHex(
    "02",
    "839bdd6fa7a66416a609a735e11de5411b98574e",
    "0123456789abcdef",
    "02",
    "03",
    "000003",
    "000002",
    "00",
    "000006",
    "000004",
    "02",
    "00000000000000000000000000000000000000aa",
    "0000000000000001",
    "01",
    "01",
    "000007",
  );
  const bytes = hexToBytes(records);

  it("decodes every field: cpu, a u64 id above 2^53 as an exact bigint, nIns, nOuts and ins in order", () => {
    // #given
    expect(bytes.length, "31 + 3·2 bytes, then 7, then 31 + 3·1").toBe(
      37 + 7 + 34,
    );

    // #when
    const [first, second, third, ...rest] = tapeout.decodeNetlist(bytes, 2);

    // #then
    expect(rest).toEqual([]);
    expect(first?.op).toBe("REF");
    if (first?.op !== "REF" || third?.op !== "REF")
      throw new Error("expected REF records at 0 and 2");
    expect(typeof first.id).toBe("bigint");
    expect(first.cpu.toLowerCase()).toBe(
      "0x839bdd6fa7a66416a609a735e11de5411b98574e",
    );
    expect(first.id).toBe(WIDE_ID);
    expect(first.nIns).toBe(2);
    expect(first.nOuts).toBe(3);
    expect(first.ins).toEqual([3, 2]);
    expect(second).toEqual({ op: "NAND", a: 6, b: 4 });
    expect(normalizeElements([third])).toEqual([
      {
        op: "REF",
        cpu: TAP02_PLACEHOLDER_CPU,
        id: 1n,
        nIns: 1,
        nOuts: 1,
        ins: [7],
      },
    ]);
  });

  it("counts the signals each record produces and re-encodes byte for byte", () => {
    // #given
    const elements = tapeout.decodeNetlist(bytes, 2);

    // #then
    expect(
      tapeout.signalCount({ nIn: 2, nOut: 1, elements }),
      "2 constants + 2 inputs + 3 + 1 + 1",
    ).toBe(9);
    expect(bytesToHex(tapeout.encodeNetlist(elements))).toBe(records);
  });

  it("encodes the largest u64 id and a LATCH record exactly", () => {
    // #given
    const elements: Element[] = [
      { op: "LATCH", d: 0x0a0b0c },
      {
        op: "REF",
        cpu: X_LAYER_XOR_1.cpu,
        id: 2n ** 64n - 1n,
        nIns: 2,
        nOuts: 1,
        ins: [2, 3],
      },
    ];

    // #when
    const encoded = bytesToHex(tapeout.encodeNetlist(elements));

    // #then
    expect(encoded).toBe(
      concatHex(
        "01",
        "0a0b0c",
        "02",
        X_LAYER_XOR_1.cpu.toLowerCase(),
        "ffffffffffffffff",
        "02",
        "01",
        "000002",
        "000003",
      ),
    );
    expect(
      normalizeElements(tapeout.decodeNetlist(hexToBytes(encoded), 2)),
    ).toEqual(normalizeElements(elements));
  });

  it.each([
    {
      label: "a REF missing its last byte",
      hex: records.slice(0, 2 + 2 * 36),
      code: "truncated record",
    },
    {
      label: "a REF that claims 255 inputs and carries none",
      hex: concatHex("02", "aa".repeat(20), "00".repeat(8), "ff", "01"),
      code: "truncated record",
    },
    {
      label: "a NAND cut inside its first operand",
      hex: "0x000000",
      code: "truncated record",
    },
    {
      label: "opcode 0x03 after a valid NAND",
      hex: "0x0000000200000303",
      code: "bad opcode",
    },
  ])("rejects $label with NetlistError code '$code'", ({ hex, code }) => {
    // #when
    const error = thrownBy(() => tapeout.decodeNetlist(hexToBytes(hex), 2));

    // #then
    expect(error).toBeInstanceOf(tapeout.NetlistError);
    expect(error).toMatchObject({ code });
  });
});

describe("REF composition evaluated locally", () => {
  it("runs a half adder whose sum is a REF to X Layer XOR #1, with stats flattened through the REF", () => {
    // #given
    const parent: Netlist = {
      nIn: 2,
      nOut: 2,
      elements: [
        { op: "NAND", a: 2, b: 3 },
        {
          op: "REF",
          cpu: X_LAYER_XOR_1.cpu,
          id: X_LAYER_XOR_1.id,
          nIns: 2,
          nOuts: 1,
          ins: [2, 3],
        },
        { op: "NAND", a: 4, b: 4 },
      ],
    };

    // #then
    expect(tapeout.checkNetlist(parent, RESOLVE_XOR_1)).toEqual([]);
    expect(tapeout.circuitStats(parent, RESOLVE_XOR_1)).toMatchObject({
      nState: 0,
      gateCount: 2 + 4,
    });
    expect(tapeout.truthTable(parent, RESOLVE_XOR_1)).toEqual(
      enumerateRows(2).map((row) => ORACLE.HALF_ADDER.evaluate(row)),
    );
    expect(tapeout.checkNetlist(parent, NO_CHILDREN)[0]?.code).toBe(
      "REF: unresolved",
    );
  });

  it("chains two REFs to XOR #1 into three-input parity and reports gateCount 8, as X Layer does", () => {
    // #given
    const parity: Netlist = {
      nIn: 3,
      nOut: 1,
      elements: [
        {
          op: "REF",
          cpu: X_LAYER_XOR_1.cpu,
          id: X_LAYER_XOR_1.id,
          nIns: 2,
          nOuts: 1,
          ins: [2, 3],
        },
        {
          op: "REF",
          cpu: X_LAYER_XOR_1.cpu,
          id: X_LAYER_XOR_1.id,
          nIns: 2,
          nOuts: 1,
          ins: [5, 4],
        },
      ],
    };

    // #then
    expect(tapeout.circuitStats(parity, RESOLVE_XOR_1)).toMatchObject({
      nState: 0,
      gateCount: 8,
    });
    for (const row of enumerateRows(3)) {
      expect(
        tapeout.evaluateCombinational(parity, row, RESOLVE_XOR_1),
        formatRow(row),
      ).toEqual([xor(xor(row[0] ?? 0, row[1] ?? 0), row[2] ?? 0)]);
    }
  });
});

describe("TAP-02 conformance vectors", () => {
  const TOGGLE_RESOLVED: ResolvedCircuit = {
    nIn: 1,
    nOut: 1,
    nState: 1,
    elements: [
      { op: "LATCH", d: 7 },
      { op: "NAND", a: 3, b: 2 },
      { op: "NAND", a: 3, b: 4 },
      { op: "NAND", a: 2, b: 4 },
      { op: "NAND", a: 5, b: 6 },
    ],
  };
  const RESOLVE_TOGGLE = resolverOf([
    { cpu: TAP02_PLACEHOLDER_CPU, id: 1n, circuit: TOGGLE_RESOLVED },
  ]);

  it.each([
    { name: "nand", vector: TAP02_NAND },
    { name: "constants", vector: TAP02_CONSTANTS },
  ])("$name: round-trips and reproduces its truth table", ({ vector }) => {
    // #given
    const bytes = hexToBytes(vector.netlist);
    const netlist: Netlist = {
      nIn: vector.nIn,
      nOut: vector.nOut,
      elements: tapeout.decodeNetlist(bytes, vector.nIn),
    };

    // #then
    expect(bytesToHex(tapeout.encodeNetlist(netlist.elements))).toBe(
      vector.netlist,
    );
    expect(tapeout.checkNetlist(netlist)).toEqual([]);
    for (const [packedInput, packedOutput] of vector.truthTable) {
      const outputs = tapeout.evaluateCombinational(
        netlist,
        unpackLsbFirst(packedInput, vector.nIn),
        NO_CHILDREN,
      );
      expect(packLsbFirst(outputs), `input ${packedInput}`).toBe(packedOutput);
    }
  });

  it("popcount8 (on-chain #3151, 385 bytes): every one of 256 rows is the population count of the inputs", () => {
    // #given
    const bytes = hexToBytes(TAP02_POPCOUNT8.netlist);
    const netlist: Netlist = {
      nIn: 8,
      nOut: 4,
      elements: tapeout.decodeNetlist(bytes, 8),
    };
    const oracle = popcount(8, 4);

    // #then
    expect(bytes.length).toBe(385);
    expect(bytesToHex(tapeout.encodeNetlist(netlist.elements))).toBe(
      TAP02_POPCOUNT8.netlist,
    );
    expect(tapeout.checkNetlist(netlist)).toEqual([]);
    expect(tapeout.circuitStats(netlist, NO_CHILDREN)).toMatchObject({
      nState: 0,
      gateCount: 55,
    });
    expect(tapeout.netlistDigest(bytes).toLowerCase()).toBe(keccak256(bytes));
    tapeout.truthTable(netlist, NO_CHILDREN).forEach((outputs, index) => {
      const inputs = enumerateRows(8)[index] ?? [];
      expect(outputs, `row ${index} ${formatRow(inputs)}`).toEqual(
        oracle.evaluate(inputs),
      );
    });
  });

  it("bounds evaluation work: refuses popcount8 under a 10-gate budget (TAP-02 §7.1)", () => {
    // #given
    const netlist: Netlist = {
      nIn: 8,
      nOut: 4,
      elements: tapeout.decodeNetlist(hexToBytes(TAP02_POPCOUNT8.netlist), 8),
    };
    const inputs = enumerateRows(8)[255] ?? [];

    // #then
    expect(() =>
      tapeout.beat(netlist, [], inputs, NO_CHILDREN, {
        maxDepth: 32,
        maxGates: 10,
      }),
    ).toThrow();
    expect(
      tapeout.beat(netlist, [], inputs, NO_CHILDREN, {
        maxDepth: 32,
        maxGates: 1000,
      }).outputs,
    ).toEqual([0, 0, 0, 1]);
  });

  it.each([
    { name: "toggle", vector: TAP02_TOGGLE, resolve: NO_CHILDREN },
    {
      name: "ref_with_state",
      vector: TAP02_REF_WITH_STATE,
      resolve: RESOLVE_TOGGLE,
    },
  ])("$name: reproduces every beat, with LATCH feedback and REF state in TAP-02 §4 order", ({
    vector,
    resolve,
  }) => {
    // #given
    const netlist: Netlist = {
      nIn: vector.nIn,
      nOut: vector.nOut,
      elements: tapeout.decodeNetlist(hexToBytes(vector.netlist), vector.nIn),
    };

    // #then
    expect(tapeout.checkNetlist(netlist, resolve)).toEqual([]);
    expect(tapeout.circuitStats(netlist, resolve)).toMatchObject({
      nState: vector.nState,
      gateCount: vector.gateCount,
    });
    expect(() =>
      tapeout.evaluateCombinational(netlist, [1], resolve),
    ).toThrow();
    vector.beats.forEach((step, index) => {
      const result = tapeout.beat(
        netlist,
        unpackLsbFirst(step.state, vector.nState),
        unpackLsbFirst(step.inputs, vector.nIn),
        resolve,
      );
      expect(
        {
          newState: packLsbFirst(result.newState),
          outputs: packLsbFirst(result.outputs),
        },
        `beat ${index}: state ${step.state}, inputs ${step.inputs}`,
      ).toEqual({ newState: step.newState, outputs: step.outputs });
    });
  });

  it("decodes the toggle netlist to the records read by hand", () => {
    expect(
      normalizeElements(
        tapeout.decodeNetlist(hexToBytes(TAP02_TOGGLE.netlist), 1),
      ),
    ).toEqual(TOGGLE_RESOLVED.elements);
  });

  it.each(TAP02_ILL_FORMED)("rejects $name with '$code'", (vector) => {
    // #given
    const bytes = hexToBytes(vector.netlist);

    if (vector.stage === "decode") {
      // #when
      const error = thrownBy(() => tapeout.decodeNetlist(bytes, vector.nIn));

      // #then
      expect(error).toBeInstanceOf(tapeout.NetlistError);
      expect(error).toMatchObject({ code: vector.code });
      return;
    }

    // #when
    const netlist: Netlist = {
      nIn: vector.nIn,
      nOut: vector.nOut,
      elements: tapeout.decodeNetlist(bytes, vector.nIn),
    };
    const issues = tapeout.checkNetlist(netlist, RESOLVE_TOGGLE);

    // #then
    expect(
      issues[0]?.code,
      `first issue, which tapeout() would revert with: ${JSON.stringify(issues)}`,
    ).toBe(vector.code);
  });

  it("reports a forward NAND reference at the offending element", () => {
    // #given
    const vector = TAP02_ILL_FORMED.find(
      (candidate) => candidate.name === "nand_forward_reference",
    );
    if (!vector) throw new Error("nand_forward_reference vector missing");
    const netlist: Netlist = {
      nIn: 2,
      nOut: 1,
      elements: tapeout.decodeNetlist(hexToBytes(vector.netlist), 2),
    };

    // #then
    expect(tapeout.checkNetlist(netlist)[0]).toMatchObject({
      code: "NAND: future signal",
      element: 0,
    });
  });
});
