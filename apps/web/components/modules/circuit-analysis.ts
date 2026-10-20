import {
  type Address,
  type Bit,
  type CircuitClosure,
  checkNetlistBytes,
  circuitStats,
  type Element,
  encodeNetlist,
  type Hex,
  type Netlist,
  type NetlistIssue,
  netlistDigest,
  signalCount,
  truthTable,
} from "@gatequest/tapeout";
import { authorVerdict } from "../../lib/author-verdict";

/**
 * What the browser works out on its own from a circuit read off X Layer: the TAP-02 checks, the
 * flattened size and the local truth table. These run on the netlist the processor returned, so
 * they check the chain's answers instead of standing in for them.
 */

export type Computed<T> =
  | { ok: true; value: T }
  | { ok: false; reason: string };

export interface NetlistAnalysis {
  byteLength: number;
  /** keccak256 of the netlist bytes. */
  digest: Hex;
  /** checkNetlistBytes; [] for every netlist a registered processor accepted at tapeout. */
  issues: NetlistIssue[];
  /** NAND + LATCH gates and state bits with every REF flattened, to set against circuitInfo. */
  flattened: Computed<{ gateCount: number; nState: number }>;
  /** Signals 0 to signals - 1 exist: two constants, the inputs, then what each record produces. */
  signals: number;
  refRecords: number;
}

function attempt<T>(compute: () => T): Computed<T> {
  try {
    return { ok: true, value: compute() };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

export function analyseNetlist(closure: CircuitClosure): NetlistAnalysis {
  const { root, resolve } = closure;
  // TAP-02 records are fixed-width and every byte belongs to one, so encoding the elements
  // decodeNetlist returned reproduces the bytes netlist(id) returned exactly.
  const bytes = encodeNetlist(root.elements);
  return {
    byteLength: bytes.length,
    digest: netlistDigest(bytes),
    issues: checkNetlistBytes(bytes, root.nIn, root.nOut, resolve),
    flattened: attempt(() => circuitStats(root, resolve)),
    signals: signalCount(root),
    refRecords: root.elements.filter((element) => element.op === "REF").length,
  };
}

/** Every row of the circuit's truth table, from GateQuest's TAP-02 evaluator. */
export function localTruthTable(closure: CircuitClosure): Computed<Bit[][]> {
  return attempt(() => truthTable(closure.root, closure.resolve));
}

export interface RecordView {
  index: number;
  element: Element;
  /** Signals the record produces, in order: one for NAND and LATCH, nOuts for a REF. */
  produces: number[];
}

/** The first `limit` records with the signal numbers each one produces. */
export function describeRecords(
  netlist: Netlist,
  limit: number,
): { shown: RecordView[]; hidden: number } {
  const shown: RecordView[] = [];
  let next = 2 + netlist.nIn;
  for (const [index, element] of netlist.elements.entries()) {
    if (index >= limit) break;
    const count = element.op === "REF" ? element.nOuts : 1;
    shown.push({
      index,
      element,
      produces: Array.from({ length: count }, (_, k) => next + k),
    });
    next += count;
  }
  return { shown, hidden: Math.max(0, netlist.elements.length - limit) };
}

/** The distinct circuits a netlist REFs, in order of first use. */
export function refTargets(netlist: Netlist): { cpu: Address; id: bigint }[] {
  const seen = new Map<string, { cpu: Address; id: bigint }>();
  for (const element of netlist.elements) {
    if (element.op !== "REF") continue;
    const key = `${element.cpu.toLowerCase()}#${element.id}`;
    if (!seen.has(key)) seen.set(key, { cpu: element.cpu, id: element.id });
  }
  return [...seen.values()];
}

/**
 * Whether a netlist read back from the chain is a parent of other authors' circuits: it REFs at
 * least one circuit, and every one of them has a pinned author who is not the parent's own, by the
 * same rule the workshop runs a prepublished parent under.
 */
export function isCrossAuthorParent(
  netlist: Netlist,
  author: Address | null,
  authorOf: (cpu: Address, id: bigint) => Address | null,
): boolean {
  return (
    authorVerdict(
      author,
      refTargets(netlist).map(({ cpu, id }) => authorOf(cpu, id)),
    ) === "other-authors"
  );
}

/** The outputs are the last nOut signals the records produce (TAP-02 §4). */
export function outputRange(netlist: Netlist): { first: number; last: number } {
  const total = signalCount(netlist);
  return { first: total - netlist.nOut, last: total - 1 };
}
