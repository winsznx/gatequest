import type { Address, Bit, Hex, Netlist } from "@gatequest/tapeout";

/**
 * The editor's semantic circuit model. It is a graph of nodes and wires with
 * stable string ids; numeric netlist signal indices only exist after compile().
 */

export type NodeId = string;
export type WireId = string;

/**
 * Pin names by node kind:
 * - INPUT:  output "out"
 * - OUTPUT: input "in"
 * - NAND:   inputs "a", "b"; output "out"
 * - MODULE: inputs "i0".."i{nIn-1}"; outputs "o0".."o{nOut-1}"
 */
export type PinName = string;

export interface PinRef {
  node: NodeId;
  pin: PinName;
}

export type PinDirection = "in" | "out";

export interface Point {
  x: number;
  y: number;
}

/**
 * A published TapeOut circuit used as a single brick. Its truth table is a cache
 * of chain reads made when the module was verified; the chain stays the source of truth.
 */
export interface ModuleBinding {
  chainId: number;
  cpu: Address;
  /** Decimal string so the model stays JSON-serialisable. */
  circuitId: string;
  nIn: number;
  nOut: number;
  label: string;
  inputNames: string[];
  outputNames: string[];
  /**
   * truthTable[packedInput] = output bits in pin order, for all 2^nIn rows.
   * Absent when the module has not been read yet; local evaluation then yields unknown outputs.
   */
  truthTable?: Bit[][];
}

interface NodeBase {
  id: NodeId;
  position: Point;
}

export type CircuitNode =
  | (NodeBase & { kind: "INPUT"; name: string; label: string; index: number })
  | (NodeBase & { kind: "OUTPUT"; name: string; label: string; index: number })
  | (NodeBase & { kind: "NAND" })
  | (NodeBase & { kind: "MODULE"; module: ModuleBinding });

export type NodeKind = CircuitNode["kind"];

/** A directed connection from an output pin to an input pin. An input pin has at most one wire. */
export interface Wire {
  id: WireId;
  from: PinRef;
  to: PinRef;
}

export interface Circuit {
  schemaVersion: 1;
  id: string;
  name: string;
  nodes: CircuitNode[];
  wires: Wire[];
}

/** Three-valued signal: null means floating/unknown (an unconnected pin, or a module not yet read). */
export type Signal = 0 | 1 | null;

export type IssueCode =
  | "DUPLICATE_ID"
  | "UNKNOWN_NODE"
  | "UNKNOWN_PIN"
  | "DIRECTION"
  | "PIN_ALREADY_DRIVEN"
  | "SELF_LOOP"
  | "CYCLE"
  | "UNCONNECTED_INPUT"
  | "UNDRIVEN_OUTPUT"
  | "INPUT_INDEX"
  | "OUTPUT_INDEX"
  | "MODULE_PIN_MISMATCH"
  | "MODULE_UNREAD"
  | "TOO_LARGE"
  | "UNUSED_GATE";

export interface Issue {
  code: IssueCode;
  /** Human copy that says what happened and what to do next. */
  message: string;
  nodeIds?: NodeId[];
  wireIds?: WireId[];
  /** "error" blocks compile/publish; "warning" only informs (e.g. an unused gate). */
  severity: "error" | "warning";
}

export interface Evaluation {
  /** Input bits in INPUT.index order. */
  inputs: Bit[];
  /** Output signals in OUTPUT.index order. */
  outputs: Signal[];
  /** Value on every pin, keyed by pinKey(), for wire and gate highlighting. */
  pins: Record<string, Signal>;
}

export interface TruthTableRow {
  /** Row index equals the LSB-first packed input integer. */
  index: number;
  inputs: Bit[];
  outputs: Signal[];
}

export interface MissionRowResult extends TruthTableRow {
  expected: Bit[];
  pass: boolean;
}

export interface MissionCheck {
  passed: boolean;
  rows: MissionRowResult[];
  firstFailingIndex: number | null;
}

export type CompileResult =
  | {
      ok: true;
      netlist: Netlist;
      bytes: Hex;
      /** keccak256 of bytes, for stable identity of a compiled draft. */
      digest: Hex;
      /** Netlist signal index assigned to each driven pin, keyed by pinKey(). */
      signalOf: Record<string, number>;
      nandCount: number;
      refCount: number;
      /** NOT-NOT pairs appended so the outputs are the last signals, as the processor requires. */
      bufferedOutputs: number;
    }
  | { ok: false; issues: Issue[] };

/** Undoable editor operations. Every edit goes through applyCommand(). */
export type Command =
  | { type: "addNode"; node: CircuitNode }
  | { type: "removeNode"; nodeId: NodeId }
  | { type: "moveNode"; nodeId: NodeId; position: Point }
  | { type: "connect"; wire: Wire }
  | { type: "disconnect"; wireId: WireId }
  | { type: "batch"; commands: Command[] };

export interface History {
  past: Circuit[];
  present: Circuit;
  future: Circuit[];
}

export type ConnectCheck = { ok: true } | { ok: false; reason: string };
