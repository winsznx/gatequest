/**
 * Checks the oracle itself against hand-written tables and published vectors,
 * so a failure elsewhere in tests/oracle points at the code under test and not
 * at the reference. Nothing here loads @gatequest/logic or @gatequest/tapeout.
 */
import { describe, expect, it } from "vitest";
import type { Bit } from "./boolean-oracle";
import {
  enumerateRows,
  firstDifference,
  nand,
  ORACLE,
  packLsbFirst,
  popcount,
  rowIndex,
  tabulate,
  unpackLsbFirst,
} from "./boolean-oracle";
import { X_LAYER_XOR_1 } from "./chain-facts";
import { FIXTURES, type OracleFixture } from "./fixtures";
import {
  analyzeOutputs,
  interpretCircuit,
  type OutputLayoutKind,
} from "./graph-interpreter";
import { hexToBytes } from "./hex";
import { keccak256 } from "./keccak256";
import { interpretNetlist, OracleNetlistError } from "./netlist-interpreter";
import { caseSeed, createRng } from "./prng";
import {
  generateNandDag,
  type NandDagSpec,
  nandDagToCircuit,
} from "./random-circuits";

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

describe("Boolean oracle", () => {
  it("enumerates rows LSB-first: input 0 is bit 0 of the row index", () => {
    expect(enumerateRows(0)).toEqual([[]]);
    expect(enumerateRows(2)).toEqual([
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ]);
    expect(enumerateRows(3)[6]).toEqual([0, 1, 1]);
    for (const [index, row] of enumerateRows(10).entries()) {
      expect(rowIndex(row), `row ${index}`).toBe(index);
    }
  });

  it("tabulates every reference function as written out by hand", () => {
    expect(tabulate(ORACLE.NOT)).toEqual([[1], [0]]);
    expect(tabulate(ORACLE.NAND)).toEqual([[1], [1], [1], [0]]);
    expect(tabulate(ORACLE.AND)).toEqual([[0], [0], [0], [1]]);
    expect(tabulate(ORACLE.OR)).toEqual([[0], [1], [1], [1]]);
    expect(tabulate(ORACLE.NOR)).toEqual([[1], [0], [0], [0]]);
    expect(tabulate(ORACLE.XOR)).toEqual([[0], [1], [1], [0]]);
    expect(tabulate(ORACLE.XNOR)).toEqual([[1], [0], [0], [1]]);
    expect(tabulate(ORACLE.HALF_ADDER)).toEqual([
      [0, 0],
      [1, 0],
      [1, 0],
      [0, 1],
    ]);
    expect(tabulate(ORACLE.FULL_ADDER)).toEqual([
      [0, 0],
      [1, 0],
      [1, 0],
      [0, 1],
      [1, 0],
      [0, 1],
      [0, 1],
      [1, 1],
    ]);
    expect(tabulate(ORACLE.MAJORITY)).toEqual([
      [0],
      [0],
      [0],
      [1],
      [0],
      [1],
      [1],
      [1],
    ]);
    expect(popcount(8, 4).evaluate([1, 1, 0, 1, 0, 0, 1, 1])).toEqual([
      1, 0, 1, 0,
    ]);
  });

  it("packs and unpacks like TAP-02 §5 and the contracts", () => {
    expect(packLsbFirst([1, 0])).toBe("0x01");
    expect(packLsbFirst([0, 1])).toBe("0x02");
    expect(packLsbFirst([1, 1])).toBe("0x03");
    expect(packLsbFirst([])).toBe("0x");
    expect(packLsbFirst([1, 1, 0, 1, 0, 0, 0, 0, 1])).toBe("0x0b01");
    expect(unpackLsbFirst("0x0b01", 9)).toEqual([1, 1, 0, 1, 0, 0, 0, 0, 1]);
    expect(unpackLsbFirst("0x", 3)).toEqual([0, 0, 0]);
    expect(unpackLsbFirst("0xff", 2)).toEqual([1, 1]);
    expect(unpackLsbFirst("0xfc", 2)).toEqual([0, 0]);
  });

  it("finds the first differing row", () => {
    expect(
      firstDifference(tabulate(ORACLE.AND), tabulate(ORACLE.AND)),
    ).toBeNull();
    expect(firstDifference(tabulate(ORACLE.AND), tabulate(ORACLE.OR))).toBe(1);
    expect(firstDifference(tabulate(ORACLE.XOR), tabulate(ORACLE.XNOR))).toBe(
      0,
    );
  });
});

describe("Keccak-256 oracle", () => {
  it("matches the published empty-string and 'abc' digests", () => {
    expect(keccak256(new Uint8Array())).toBe(
      "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470",
    );
    expect(keccak256(utf8("abc"))).toBe(
      "0x4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45",
    );
  });

  it("reproduces the TAP-02 §6 function selectors", () => {
    const selector = (signature: string): string =>
      keccak256(utf8(signature)).slice(0, 10);
    expect(selector("nextId()")).toBe("0x61b8ce8c");
    expect(selector("circuitInfo(uint256)")).toBe("0x084d60f1");
    expect(selector("netlist(uint256)")).toBe("0x3fc4be56");
    expect(selector("eval(uint256,bytes)")).toBe("0x934d06ea");
    expect(selector("step(uint256,bytes,bytes)")).toBe("0xe8281a1a");
    expect(selector("tapeout(bytes,uint32,uint32)")).toBe("0x7bd3ac1d");
  });
});

describe("seeded PRNG", () => {
  it("replays the same stream for the same seed", () => {
    const first = createRng(caseSeed(7, 3));
    const second = createRng(caseSeed(7, 3));
    const draws = Array.from({ length: 16 }, () => first.int(0, 1000));
    expect(Array.from({ length: 16 }, () => second.int(0, 1000))).toEqual(
      draws,
    );
    expect(caseSeed(7, 3)).not.toBe(caseSeed(7, 4));
  });

  it("shuffles into a permutation", () => {
    const values = Array.from({ length: 50 }, (_, i) => i);
    const shuffled = createRng(99).shuffle(values);
    expect(shuffled).not.toEqual(values);
    expect([...shuffled].sort((left, right) => left - right)).toEqual(values);
  });
});

describe("reference netlist interpreter", () => {
  it("evaluates X Layer XOR #1 to the outputs eval returned on chain", () => {
    const bytes = hexToBytes(X_LAYER_XOR_1.netlist);
    for (const { packedInput, packedOutput } of X_LAYER_XOR_1.eval) {
      const run = interpretNetlist(
        bytes,
        X_LAYER_XOR_1.circuitInfo,
        unpackLsbFirst(packedInput, 2),
      );
      expect(packLsbFirst(run.outputs), `input ${packedInput}`).toBe(
        packedOutput,
      );
    }
  });

  it("reads constants and takes the last nOut signals (TAP-02 'constants' vector)", () => {
    const bytes = hexToBytes("0x0000000200000100000000000002");
    expect(interpretNetlist(bytes, { nIn: 1, nOut: 2 }, [0]).outputs).toEqual([
      1, 1,
    ]);
    expect(interpretNetlist(bytes, { nIn: 1, nOut: 2 }, [1]).outputs).toEqual([
      0, 1,
    ]);
  });

  it("rejects forward references, LATCH records and too few outputs", () => {
    const shape = { nIn: 2, nOut: 1 };
    expect(() =>
      interpretNetlist(
        hexToBytes("0x0000000200000500000002000003"),
        shape,
        [0, 0],
      ),
    ).toThrow(OracleNetlistError);
    expect(() =>
      interpretNetlist(hexToBytes("0x01000004"), shape, [0, 0]),
    ).toThrow(OracleNetlistError);
    expect(() => interpretNetlist(hexToBytes("0x"), shape, [0, 0])).toThrow(
      OracleNetlistError,
    );
    expect(() =>
      interpretNetlist(hexToBytes("0x0000000200"), shape, [0, 0]),
    ).toThrow(/truncated/);
  });
});

describe("reference graph interpreter and fixtures", () => {
  it.each(
    FIXTURES.map((fixture) => [fixture.name, fixture] as const),
  )("%s computes its oracle function on every row", (_name, fixture: OracleFixture) => {
    for (const [index, inputs] of enumerateRows(
      fixture.computes.nIn,
    ).entries()) {
      expect(
        interpretCircuit(fixture.circuit, inputs).outputs,
        `${fixture.name} row ${index}`,
      ).toEqual(fixture.computes.evaluate(inputs));
    }
  });

  it("classifies each fixture's output layout and cone as worked out by hand", () => {
    // #when
    const layout = Object.fromEntries(
      FIXTURES.map((fixture) => {
        const { cone, kind } = analyzeOutputs(fixture.circuit);
        return [fixture.name, { cone: cone.size, kind }];
      }),
    );
    // #then
    expect(layout).toEqual({
      "and-nand-only": { cone: 2, kind: "unbuffered" },
      "and-alternative": { cone: 3, kind: "unbuffered" },
      "or-three-nand": { cone: 3, kind: "unbuffered" },
      "xor-four-nand": { cone: 4, kind: "unbuffered" },
      "xnor-five-nand": { cone: 5, kind: "unbuffered" },
      "half-adder": { cone: 5, kind: "unbuffered" },
      "majority-3": { cone: 6, kind: "unbuffered" },
      "full-adder-nine-nand": { cone: 9, kind: "unbuffered" },
      "wrong-xor-missing-half": { cone: 3, kind: "unbuffered" },
      "nand-feeds-and": { cone: 2, kind: "buffer-by-contract" },
      "input-passthrough": { cone: 1, kind: "buffer-required" },
      "shared-output": { cone: 4, kind: "buffer-required" },
      "half-adder-ref-xor": { cone: 3, kind: "unbuffered" },
    });
  });
});

function evaluateSpec(spec: NandDagSpec, inputs: readonly Bit[]): Bit[] {
  const gateValues: Bit[] = [];
  const read = (source: NandDagSpec["outputs"][number]): Bit => {
    const value =
      source.kind === "input" ? inputs[source.index] : gateValues[source.index];
    if (value === undefined)
      throw new RangeError(`unknown source ${source.kind} ${source.index}`);
    return value;
  };
  for (const gate of spec.gates)
    gateValues.push(nand(read(gate.a), read(gate.b)));
  return spec.outputs.map(read);
}

describe("random circuit generator", () => {
  it("builds circuits that compute their spec, within the requested bounds", () => {
    for (let caseIndex = 0; caseIndex < 200; caseIndex++) {
      const rng = createRng(caseSeed(1, caseIndex));
      const spec = generateNandDag(rng);
      const circuit = nandDagToCircuit(spec, rng, `case-${caseIndex}`);
      expect(spec.nIn).toBeGreaterThanOrEqual(2);
      expect(spec.nIn).toBeLessThanOrEqual(4);
      expect(spec.nOut).toBeGreaterThanOrEqual(1);
      expect(spec.nOut).toBeLessThanOrEqual(3);
      expect(spec.gates.length).toBeGreaterThanOrEqual(1);
      expect(spec.gates.length).toBeLessThanOrEqual(24);
      for (const inputs of enumerateRows(spec.nIn)) {
        expect(interpretCircuit(circuit, inputs).outputs).toEqual(
          evaluateSpec(spec, inputs),
        );
      }
    }
  });

  it("exercises every output layout, including outputs wired straight from inputs or shared", () => {
    // #given
    const counts: Record<OutputLayoutKind, number> = {
      unbuffered: 0,
      "buffer-required": 0,
      "buffer-by-contract": 0,
    };
    // #when
    for (let caseIndex = 0; caseIndex < 300; caseIndex++) {
      const rng = createRng(caseSeed(1, caseIndex));
      const circuit = nandDagToCircuit(
        generateNandDag(rng),
        rng,
        `case-${caseIndex}`,
      );
      counts[analyzeOutputs(circuit).kind] += 1;
    }
    // #then
    expect(
      Math.min(...Object.values(counts)),
      JSON.stringify(counts),
    ).toBeGreaterThanOrEqual(30);
  });
});
