import {
  type Bit,
  type ChainEvaluation,
  indexToBits,
  packBits,
} from "@gatequest/tapeout";
import { describe, expect, it } from "vitest";
import {
  compareTruthTables,
  outOfLine,
  rowVerdict,
} from "./truth-table-comparison";

const CPU = "0x839bdD6fa7A66416A609A735e11DE5411B98574e" as const;
const XOR: Bit[][] = [[0], [1], [1], [0]];

function evaluation(inputs: Bit[], outputs: Bit[]): ChainEvaluation {
  return {
    chainId: 196,
    cpu: CPU,
    id: 1n,
    inputs,
    packedInput: packBits(inputs),
    packedOutput: packBits(outputs),
    outputs,
    blockNumber: 73_600_000n,
    rpcUrl: "https://rpc.xlayer.tech",
    calldata: "0x",
    via: "multicall3",
    startedAt: 0,
    completedAt: 1,
    latencyMs: 1,
  };
}

/** eval answers for every row of `table`, in row order. */
function answers(table: readonly Bit[][]): ChainEvaluation[] {
  return table.map((outputs, index) =>
    evaluation(indexToBits(index, 2), [...outputs]),
  );
}

describe("compareTruthTables", () => {
  it("reports every row as a match when all three sources agree", () => {
    // #given
    const input = { nIn: 2, live: answers(XOR), local: XOR, pinned: XOR };
    // #when
    const comparison = compareTruthTables(input);
    // #then
    expect(comparison.rows.map(rowVerdict)).toEqual([
      "match",
      "match",
      "match",
      "match",
    ]);
  });

  it("counts a row where X Layer disagrees with the local evaluator and the pinned table", () => {
    // #given
    const live = answers([[0], [1], [1], [1]]);
    // #when
    const comparison = compareTruthTables({
      nIn: 2,
      live,
      local: XOR,
      pinned: XOR,
    });
    // #then
    expect({
      local: comparison.mismatchesWithLocal,
      pinned: comparison.mismatchesWithPinned,
      localPinned: comparison.mismatchesLocalPinned,
      verdict: comparison.rows.map(rowVerdict)[3],
    }).toEqual({ local: 1, pinned: 1, localPinned: 0, verdict: "mismatch" });
  });

  it("flags only X Layer when the two other sources agree against it", () => {
    // #given
    const live = answers([[0], [1], [1], [1]]);
    const { rows } = compareTruthTables({
      nIn: 2,
      live,
      local: XOR,
      pinned: XOR,
    });
    const row = rows[3];
    if (!row) throw new Error("row 3 is missing");
    // #when
    const flagged = outOfLine(row);
    // #then
    expect(flagged).toEqual({ live: true, local: false, pinned: false });
  });

  it("flags both sides when only two sources are there and they differ", () => {
    // #given
    const { rows } = compareTruthTables({
      nIn: 2,
      live: answers([[1], [1], [1], [0]]),
      local: XOR,
      pinned: null,
    });
    const row = rows[0];
    if (!row) throw new Error("row 0 is missing");
    // #when
    const flagged = outOfLine(row);
    // #then
    expect(flagged).toEqual({ live: true, local: true, pinned: false });
  });

  it("lines answers up by packed input, whatever order they arrive in", () => {
    // #given
    const shuffled = [...answers(XOR)].reverse();
    // #when
    const comparison = compareTruthTables({
      nIn: 2,
      live: shuffled,
      local: XOR,
      pinned: null,
    });
    // #then
    expect(comparison.rows.map(rowVerdict)).toEqual([
      "match",
      "match",
      "match",
      "match",
    ]);
  });

  it("leaves every row unread until X Layer answers", () => {
    // #when
    const comparison = compareTruthTables({
      nIn: 2,
      live: null,
      local: XOR,
      pinned: XOR,
    });
    // #then
    expect({
      answered: comparison.answered,
      verdicts: new Set(comparison.rows.map(rowVerdict)),
    }).toEqual({ answered: 0, verdicts: new Set(["unread"]) });
  });

  it("reports the local evaluator against the pinned table before X Layer answers", () => {
    // #given
    const local: Bit[][] = [[1], [1], [1], [0]];
    // #when
    const comparison = compareTruthTables({
      nIn: 2,
      live: null,
      local,
      pinned: XOR,
    });
    // #then
    expect({
      count: comparison.mismatchesLocalPinned,
      verdict: comparison.rows.map(rowVerdict)[0],
    }).toEqual({ count: 1, verdict: "mismatch" });
  });

  it("calls an answer with nothing to compare against unchecked", () => {
    // #when
    const comparison = compareTruthTables({
      nIn: 2,
      live: answers(XOR),
      local: null,
      pinned: null,
    });
    // #then
    expect(new Set(comparison.rows.map(rowVerdict))).toEqual(
      new Set(["unchecked"]),
    );
  });

  it("builds one row per input combination, packed LSB-first", () => {
    // #when
    const comparison = compareTruthTables({
      nIn: 2,
      live: null,
      local: null,
      pinned: null,
    });
    // #then
    expect(comparison.rows.map((row) => [row.inputs, row.packedInput])).toEqual(
      [
        [[0, 0], "0x00"],
        [[1, 0], "0x01"],
        [[0, 1], "0x02"],
        [[1, 1], "0x03"],
      ],
    );
  });
});
