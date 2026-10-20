import {
  type Bit,
  type ChainEvaluation,
  type Hex,
  indexToBits,
  packBits,
} from "@gatequest/tapeout";
import { sameBits } from "../../lib/bits";

/**
 * Lines up a circuit's truth table from three independent sources: eval on X Layer, GateQuest's
 * TAP-02 evaluator running the netlist read from the chain, and the table pinned in the curated
 * registry. Every pair that can be compared is compared, so no disagreement goes unreported.
 */

export type Agreement = "match" | "mismatch";

export interface ComparisonRow {
  /** Row i holds the inputs whose LSB-first packing is i (TAP-02 §5). */
  index: number;
  inputs: Bit[];
  packedInput: Hex;
  /** eval's answer for these inputs; null until X Layer has answered. */
  live: ChainEvaluation | null;
  /** The local TAP-02 result; null when it could not be computed. */
  local: Bit[] | null;
  /** The pinned row; null when there is no pinned table to compare with. */
  pinned: Bit[] | null;
  liveVsLocal: Agreement | null;
  liveVsPinned: Agreement | null;
  localVsPinned: Agreement | null;
}

/**
 * "mismatch" when any two sources disagree. "match" needs X Layer's answer and at least one other
 * source agreeing with it. "unread" means X Layer has not answered this row; "unchecked" means it
 * answered but nothing else was available to compare with.
 */
export type RowVerdict = "match" | "mismatch" | "unread" | "unchecked";

export interface TableComparison {
  rows: ComparisonRow[];
  /** Rows X Layer has answered. */
  answered: number;
  mismatchesWithLocal: number;
  mismatchesWithPinned: number;
  /** Local and pinned disagree: the netlist read now is not the one that was pinned, or an evaluator is wrong. */
  mismatchesLocalPinned: number;
}

export interface ComparisonInput {
  nIn: number;
  live: readonly ChainEvaluation[] | null;
  local: readonly (readonly Bit[])[] | null;
  pinned: readonly (readonly Bit[])[] | null;
}

function agreement(
  a: readonly Bit[] | null,
  b: readonly Bit[] | null,
): Agreement | null {
  if (a === null || b === null) return null;
  return sameBits(a, b) ? "match" : "mismatch";
}

export function compareTruthTables({
  nIn,
  live,
  local,
  pinned,
}: ComparisonInput): TableComparison {
  // Matched by packed input rather than position, so a row can only ever meet its own answer.
  const liveByInput = new Map(
    (live ?? []).map((evaluation) => [evaluation.packedInput, evaluation]),
  );
  const rows = Array.from({ length: 2 ** nIn }, (_, index): ComparisonRow => {
    const inputs = indexToBits(index, nIn);
    const packedInput = packBits(inputs);
    const liveRow = liveByInput.get(packedInput) ?? null;
    const localSource = local?.[index];
    const pinnedSource = pinned?.[index];
    const localRow = localSource ? [...localSource] : null;
    const pinnedRow = pinnedSource ? [...pinnedSource] : null;
    const liveBits = liveRow?.outputs ?? null;
    return {
      index,
      inputs,
      packedInput,
      live: liveRow,
      local: localRow,
      pinned: pinnedRow,
      liveVsLocal: agreement(liveBits, localRow),
      liveVsPinned: agreement(liveBits, pinnedRow),
      localVsPinned: agreement(localRow, pinnedRow),
    };
  });
  const count = (predicate: (row: ComparisonRow) => boolean): number =>
    rows.filter(predicate).length;
  return {
    rows,
    answered: count((row) => row.live !== null),
    mismatchesWithLocal: count((row) => row.liveVsLocal === "mismatch"),
    mismatchesWithPinned: count((row) => row.liveVsPinned === "mismatch"),
    mismatchesLocalPinned: count((row) => row.localVsPinned === "mismatch"),
  };
}

/**
 * Which sources are out of line on a row: a source is flagged when it disagrees with another source
 * and agrees with none. With two sources against one, only the odd one is flagged; with two that
 * differ, or three that all differ, every one is.
 */
export function outOfLine(row: ComparisonRow): {
  live: boolean;
  local: boolean;
  pinned: boolean;
} {
  const flagged = (comparisons: readonly (Agreement | null)[]): boolean =>
    comparisons.includes("mismatch") && !comparisons.includes("match");
  return {
    live: flagged([row.liveVsLocal, row.liveVsPinned]),
    local: flagged([row.liveVsLocal, row.localVsPinned]),
    pinned: flagged([row.liveVsPinned, row.localVsPinned]),
  };
}

export function rowVerdict(row: ComparisonRow): RowVerdict {
  const pairs = [row.liveVsLocal, row.liveVsPinned, row.localVsPinned];
  if (pairs.includes("mismatch")) return "mismatch";
  if (row.live === null) return "unread";
  return row.liveVsLocal === "match" || row.liveVsPinned === "match"
    ? "match"
    : "unchecked";
}
