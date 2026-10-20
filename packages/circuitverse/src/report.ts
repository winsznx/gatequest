import type { Circuit, Signal } from "@gatequest/logic";
import type { JsonObject } from "./json";

/** A settled signal. CircuitVerse 1-bit wires and TapeOut bits both carry these. */
export type Bit = Exclude<Signal, null>;

/**
 * The two JSON layouts that share the `.cv` extension. Legacy is the saved-project
 * layout (`scopes[]`) every CircuitVerse write path except the Vue v1 Export dialog
 * produces; Canonical v1 (`formatVersion: "v1"`) comes only from that dialog.
 */
export type CvLayout = "legacy" | "canonical-v1" | "unknown";

/** A legacy saved project, read leniently. Scope contents stay as parsed until a scope is analysed. */
export interface CvProject {
  readonly layout: "legacy";
  readonly name: string | null;
  /** Scope id of the tab that was open when the file was saved. */
  readonly focussedCircuit: string | null;
  readonly scopes: readonly CvScope[];
}

export interface CvScope {
  /**
   * The scope id as a decimal string. Files store it as a JSON number; SubCircuit records refer
   * to it as a string. Unique within a project: a repeated or missing id becomes "scope-<position>".
   */
  readonly id: string;
  readonly name: string;
  /** The scope object exactly as parsed from the file. */
  readonly data: JsonObject;
}

export type ParseErrorCode =
  | "FILE_TOO_LARGE"
  | "NOT_TEXT"
  | "NOT_JSON"
  | "CANONICAL_NOT_SUPPORTED"
  | "UNKNOWN_LAYOUT"
  | "INVALID_PROJECT";

export type ParseResult =
  | { ok: true; layout: "legacy"; project: CvProject }
  | { ok: false; layout: CvLayout; code: ParseErrorCode; message: string };

export type ImportIssueCode =
  // Errors: the scope or selection cannot be imported.
  | "SCOPE_NOT_FOUND"
  | "MISSING_NODES"
  | "MALFORMED_NODE"
  | "MALFORMED_ELEMENT"
  | "INVALID_NUMBER"
  | "NODE_OUT_OF_RANGE"
  | "UNSUPPORTED_ELEMENT"
  | "DUPLICATE_NODE_CLAIM"
  | "UNCONNECTED_PIN"
  | "PIN_TYPE_MISMATCH"
  | "MULTI_BIT"
  | "GATE_INPUT_COUNT"
  | "FLOATING_INPUT"
  | "CONTENTION"
  | "NO_OUTPUTS"
  | "CHOOSE_OUTPUTS"
  | "TOO_MANY_OUTPUTS"
  | "INVALID_OUTPUT_SELECTION"
  | "NO_INPUTS"
  | "TOO_MANY_INPUTS"
  | "COMBINATIONAL_LOOP"
  | "CIRCUIT_TOO_LARGE"
  | "CIRCUIT_INVALID"
  | "VERIFICATION_FAILED"
  | "TESTBENCH_INVALID"
  | "TESTBENCH_SEQUENTIAL"
  /** CircuitVerse's editor would join wires the file keeps apart (see geometry.ts). */
  | "AMBIGUOUS_WIRING"
  /** The importer threw on input it didn't expect; reported instead of crashing the caller. */
  | "INTERNAL_ERROR"
  // Notices: the import goes ahead and says what it left out.
  | "ANNOTATIONS_IGNORED"
  | "IGNORED_KEY"
  | "DROPPED_NODES"
  | "STRAY_NODE_KEPT"
  | "UNUSED_INPUTS"
  | "UNUSED_GATES"
  | "TESTBENCH_SKIPPED";

export interface ImportIssue {
  code: ImportIssueCode;
  /**
   * Errors block the import; notices only say what the importer left out. A problem in a part
   * the selected outputs don't use is a notice that keeps its error code.
   */
  severity: "error" | "notice";
  /** Human copy that names the CircuitVerse element and says what to do. */
  message: string;
  /** CircuitVerse class name of the element the issue is about, such as "AndGate". */
  elementType?: string;
  elementLabel?: string | null;
  /** Position of the element in its scope array, so `AndGate[0]` is index 0. */
  elementIndex?: number;
  /** Set only on the line that sums up issues of this code left out of a long list: how many. */
  unlisted?: number;
}

export interface ElementCount {
  type: string;
  count: number;
}

/** The records of one element type, with their non-empty labels in file order. */
export interface ElementGroup extends ElementCount {
  labels: string[];
}

export type UnsupportedElement = ElementGroup;

export interface PortSummary {
  /** Position in the scope's Input or Output array. */
  index: number;
  label: string | null;
  /** null when the record has no readable bit width. */
  bitWidth: number | null;
}

export interface CvScopeSummary {
  id: string;
  name: string;
  /** Every element type in the scope with its record count, in file order. */
  elements: ElementCount[];
  inputs: PortSummary[];
  outputs: PortSummary[];
  /** Element types the importer cannot represent, sorted by type name. */
  unsupported: UnsupportedElement[];
  /** True when at least one output can be imported on its own. */
  supported: boolean;
  /** The errors that make the scope unsupported; empty when it is supported. */
  reasons: ImportIssue[];
}

export interface ImportOptions {
  /**
   * Output element indexes (positions in the scope's Output array) to import, in output-bit order.
   * Omitted or empty selects every output when the scope has at most two.
   */
  outputs?: readonly number[];
}

/** One input or output of the imported circuit. */
export interface ImportedPort {
  /** TapeOut bit position: input k is bit k of the packed input. */
  index: number;
  label: string | null;
  /** Position of the CircuitVerse Input or Output element in its scope array. */
  cvElementIndex: number;
  /** Id of the INPUT or OUTPUT node in the imported circuit. */
  nodeId: string;
}

export interface NodeProvenance {
  cvType: string;
  cvLabel: string | null;
  cvElementIndex: number;
  /**
   * Lowering step that produced a NAND: "nand", "not", "or", "x0".."x3" (the four NANDs of a 2-input XOR),
   * "out" for the copy placed last so the processor reads it as the output, or "buf0" for the inverter in
   * front of an output wired straight to an input. null for INPUT and OUTPUT nodes.
   */
  step: string | null;
}

export interface Verification {
  rows: number;
  equivalent: boolean;
  /** Packed input indexes where the lowered circuit disagrees with the CircuitVerse gates. */
  mismatchedRows: number[];
}

export interface TruthRow {
  /** LSB-first packed input: input k is bit k of the index. */
  index: number;
  inputs: Bit[];
  /** Outputs of the CircuitVerse gate-level evaluation of the selected outputs. */
  circuitverse: Bit[];
  /** Outputs of logic.evaluate on the lowered NAND circuit. */
  lowered: Signal[];
}

export interface TestbenchSummary {
  rows: number;
  passed: number;
}

export interface ImportReport {
  scope: { id: string; name: string };
  /** Supported element types in the scope, in file order. */
  understood: ElementGroup[];
  /** Annotations (Text, Rectangle, Arrow, ImageAnnotation), which carry no logic. */
  ignored: ElementGroup[];
  unsupported: UnsupportedElement[];
  /** Connected components of the scope's wiring; null when the wiring was not read. */
  nets: number | null;
  /** Errors first reached by the pipeline, plus notices about what was left out. */
  issues: ImportIssue[];
  inputs: ImportedPort[];
  outputs: ImportedPort[];
  /** Output element indexes that were imported, in output-bit order. */
  selectedOutputs: number[];
  nandCount: number;
  /** Where every node of the imported circuit came from, keyed by node id. */
  provenance: Record<string, NodeProvenance>;
  verification: Verification | null;
  truthTable: TruthRow[];
  /** Replay of the scope's combinational testbenchData; null when the scope has none. */
  testbench: TestbenchSummary | null;
}

export type ImportResult =
  | { ok: true; circuit: Circuit; report: ImportReport }
  | { ok: false; report: ImportReport };

export interface TestbenchFailure {
  group: string;
  row: number;
  /**
   * The saved values as the file holds them. CircuitVerse compares them as text with the
   * output's "0" or "1", so only the strings "0" and "1" can ever pass; null where a value is missing.
   */
  expected: (string | number | null)[];
  actual: Bit[];
}

export type TestbenchReplay =
  | {
      ok: true;
      rows: number;
      passed: number;
      failures: TestbenchFailure[];
      /** Groups that could not be replayed, with the reason. */
      skipped: ImportIssue[];
    }
  | { ok: false; issues: ImportIssue[] };
