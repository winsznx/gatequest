import {
  CURATED_MODULES,
  getModule,
  resolveCuratedCircuit,
} from "@gatequest/content";
import {
  type Address,
  type CircuitClosure,
  type CircuitRef,
  decodeNetlist,
  encodeNetlist,
} from "@gatequest/tapeout";
import { bytesToHex, hexToBytes, keccak256 } from "viem";
import { describe, expect, it } from "vitest";
import {
  analyseNetlist,
  describeRecords,
  isCrossAuthorParent,
  localTruthTable,
  outputRange,
} from "./circuit-analysis";

function refOf(key: string): CircuitRef {
  const module = getModule(key);
  return { cpu: module.cpu, id: BigInt(module.circuitId) };
}

/** A closure over the pinned netlists, shaped like the one loadClosure returns. */
function closureOf(
  key: string,
  resolve: CircuitClosure["resolve"] = resolveCuratedCircuit,
): CircuitClosure {
  const root = resolveCuratedCircuit(refOf(key));
  if (!root) throw new Error(`${key} is not curated`);
  return { root, resolve, refs: [] };
}

describe("analyseNetlist", () => {
  it("re-encodes every curated netlist to exactly the bytes the processor stored", () => {
    // #when
    const mismatched = CURATED_MODULES.filter((module) => {
      const bytes = hexToBytes(module.netlist);
      const again = encodeNetlist(decodeNetlist(bytes, module.nIn));
      return bytesToHex(again) !== module.netlist.toLowerCase();
    }).map((module) => module.key);
    // #then
    expect(mismatched).toEqual([]);
  });

  it("digests the netlist bytes the processor returned", () => {
    // #given
    const xor = getModule("xor-tapeout-1");
    // #when
    const analysis = analyseNetlist(closureOf("xor-tapeout-1"));
    // #then
    expect({ digest: analysis.digest, bytes: analysis.byteLength }).toEqual({
      digest: keccak256(xor.netlist),
      bytes: 28,
    });
  });

  it("finds no issue and flattens a NAND circuit to its own gate count", () => {
    // #when
    const analysis = analyseNetlist(closureOf("xor-tapeout-1"));
    // #then
    expect({
      issues: analysis.issues,
      flattened: analysis.flattened,
      signals: analysis.signals,
    }).toEqual({
      issues: [],
      flattened: { ok: true, value: { gateCount: 4, nState: 0 } },
      signals: 8,
    });
  });

  it("flattens a REF parent through its child, as circuitInfo does", () => {
    // #given
    const parent = getModule("trace-243-2");
    // #when
    const analysis = analyseNetlist(closureOf("trace-243-2"));
    // #then
    expect({
      issues: analysis.issues,
      flattened: analysis.flattened,
      refRecords: analysis.refRecords,
    }).toEqual({
      issues: [],
      flattened: {
        ok: true,
        value: { gateCount: parent.gateCount, nState: 0 },
      },
      refRecords: 1,
    });
  });

  it("reports a REF whose target was not loaded instead of guessing", () => {
    // #given
    const closure = closureOf("trace-243-2", () => undefined);
    // #when
    const analysis = analyseNetlist(closure);
    // #then
    expect({
      codes: analysis.issues.map((issue) => issue.code),
      flattened: analysis.flattened.ok,
    }).toEqual({ codes: ["REF: unresolved"], flattened: false });
  });
});

describe("localTruthTable", () => {
  it("evaluates a NAND circuit row by row", () => {
    // #when
    const table = localTruthTable(closureOf("xor-tapeout-1"));
    // #then
    expect(table).toEqual({ ok: true, value: [[0], [1], [1], [0]] });
  });

  it("evaluates a REF parent through its child to the pinned table", () => {
    // #given
    const parent = getModule("trace-243-2");
    // #when
    const table = localTruthTable(closureOf("trace-243-2"));
    // #then
    expect(table).toEqual({ ok: true, value: parent.truthTable });
  });

  it("explains why it cannot evaluate a REF to a circuit it does not have", () => {
    // #when
    const table = localTruthTable(closureOf("trace-243-2", () => undefined));
    // #then
    expect(table).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/not loaded/),
    });
  });
});

describe("describeRecords", () => {
  it("numbers the signals each NAND produces after the inputs", () => {
    // #given
    const { root } = closureOf("xor-tapeout-1");
    // #when
    const { shown, hidden } = describeRecords(root, 10);
    // #then
    expect({
      produces: shown.map((record) => record.produces),
      hidden,
    }).toEqual({ produces: [[4], [5], [6], [7]], hidden: 0 });
  });

  it("gives a REF one signal per output of its target", () => {
    // #given
    const { root } = closureOf("trace-243-2");
    // #when
    const { shown } = describeRecords(root, 10);
    // #then
    expect(shown.map((record) => record.produces)).toEqual([[6, 7]]);
  });

  it("stops at the limit and counts what it left out", () => {
    // #given
    const { root } = closureOf("xor-tapeout-1");
    // #when
    const { shown, hidden } = describeRecords(root, 3);
    // #then
    expect({ shown: shown.length, hidden }).toEqual({ shown: 3, hidden: 1 });
  });
});

describe("outputRange", () => {
  it("takes the last nOut signals as the outputs", () => {
    // #when
    const range = outputRange(closureOf("trace-243-2").root);
    // #then
    expect(range).toEqual({ first: 6, last: 7 });
  });
});

describe("isCrossAuthorParent", () => {
  const parent = getModule("trace-243-2");
  const child = getModule("trace-243-1");
  const authorOf = (): Address | null => child.author?.address ?? null;

  it("is true when a REF points at a circuit another address taped out", () => {
    // #when
    const crossAuthor = isCrossAuthorParent(
      closureOf("trace-243-2").root,
      parent.author?.address ?? null,
      authorOf,
    );
    // #then
    expect(crossAuthor).toBe(true);
  });

  it("is false when the child has the parent's author", () => {
    // #given
    const sameAuthor = child.author?.address ?? null;
    // #when
    const crossAuthor = isCrossAuthorParent(
      closureOf("trace-243-2").root,
      sameAuthor,
      authorOf,
    );
    // #then
    expect(crossAuthor).toBe(false);
  });

  it("is false when the parent's author is not known", () => {
    // #when
    const crossAuthor = isCrossAuthorParent(
      closureOf("trace-243-2").root,
      null,
      authorOf,
    );
    // #then
    expect(crossAuthor).toBe(false);
  });

  it("is false for a netlist without REF", () => {
    // #when
    const crossAuthor = isCrossAuthorParent(
      closureOf("xor-tapeout-1").root,
      parent.author?.address ?? null,
      authorOf,
    );
    // #then
    expect(crossAuthor).toBe(false);
  });

  describe("with two REF children", () => {
    const other = refOf("and-gatesmith-1");
    const own = refOf("xor-tapeout-1");
    const twoChildren = {
      nIn: 2,
      nOut: 1,
      elements: [
        { op: "REF" as const, ...other, nIns: 2, nOuts: 1, ins: [2, 3] },
        { op: "REF" as const, ...own, nIns: 2, nOuts: 1, ins: [2, 4] },
      ],
    };
    const PARENT_AUTHOR: Address = "0xB537239EF0106e64585FF17c67eacc184Bd84D86";
    const OTHER_AUTHOR: Address = "0x254e8b6A0a5ef72d0F10C8bC4f0eB14e66cA828b";

    it("is false when only one of them is another author's", () => {
      // #given the second child was taped out by the parent's own author
      const authors = (cpu: Address): Address | null =>
        cpu.toLowerCase() === other.cpu.toLowerCase()
          ? OTHER_AUTHOR
          : PARENT_AUTHOR;
      // #when
      const crossAuthor = isCrossAuthorParent(
        twoChildren,
        PARENT_AUTHOR,
        authors,
      );
      // #then
      expect(crossAuthor).toBe(false);
    });

    it("is false when one of them has no pinned author", () => {
      // #given
      const authors = (cpu: Address): Address | null =>
        cpu.toLowerCase() === other.cpu.toLowerCase() ? OTHER_AUTHOR : null;
      // #when
      const crossAuthor = isCrossAuthorParent(
        twoChildren,
        PARENT_AUTHOR,
        authors,
      );
      // #then
      expect(crossAuthor).toBe(false);
    });

    it("is true when both are other authors'", () => {
      // #given
      const authors = (): Address | null => OTHER_AUTHOR;
      // #when
      const crossAuthor = isCrossAuthorParent(
        twoChildren,
        PARENT_AUTHOR,
        authors,
      );
      // #then
      expect(crossAuthor).toBe(true);
    });
  });
});
