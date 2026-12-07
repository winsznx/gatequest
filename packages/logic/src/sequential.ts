import {
  type Bit,
  beat,
  checkNetlist,
  type Element,
  encodeNetlist,
  type Hex,
  indexToBits,
  type Netlist,
  netlistDigest,
} from "@gatequest/tapeout";
import { compile } from "./compile";
import { semanticRows } from "./evaluate";
import type { Circuit, Issue, Signal } from "./types";

/**
 * A board with memory, drawn as plain combinational logic: its last `stateBits` inputs are the
 * stored bits as they are now, and its first `stateBits` outputs are what those bits become at
 * the next beat. compileSequential closes that loop with TAP-02 LATCH records, so the published
 * circuit has only the remaining inputs, holds the stored bits as state, and outputs them.
 */
export interface MemoryLayout {
  /** How many of the board's inputs, counted from the last one, are stored bits. */
  stateBits: number;
}

export type SequentialCompileResult =
  | {
      ok: true;
      netlist: Netlist;
      nState: number;
      bytes: Hex;
      digest: Hex;
    }
  | { ok: false; issues: Issue[] };

/** One beat of a board with memory, for every stored value and every input. */
export interface SequentialRow {
  /** LSB-first packing of state, then inputs: state + inputs * 2^nState. */
  index: number;
  state: Bit[];
  inputs: Bit[];
  /** The board's next-state outputs; null where a pin floats. */
  next: Signal[];
}

/** Signals 0 and 1 are the constants; input i is signal 2 + i (TAP-02 §2). */
const FIRST_INPUT_SIGNAL = 2;

/**
 * Compiles a board with memory into a TAP-02 netlist with LATCH records. The board compiles as a
 * combinational circuit first, where stored bit j is input nIn + j and so signal 2 + nIn + j.
 * The LATCHes go first in the sequential netlist, where element j is exactly that signal, so every
 * later signal keeps its number. Each LATCH samples its next-state output (a forward reference,
 * which TAP-02 allows only for LATCH), and NOT-NOT buffers put the stored bits last as outputs.
 */
export function compileSequential(
  circuit: Circuit,
  layout: MemoryLayout,
): SequentialCompileResult {
  const combinational = compile(circuit);
  if (!combinational.ok) return combinational;
  const { netlist } = combinational;
  const k = layout.stateBits;
  if (!Number.isInteger(k) || k < 1 || k > netlist.nIn || k > netlist.nOut) {
    return {
      ok: false,
      issues: [
        {
          code: "TOO_LARGE",
          severity: "error",
          message: `A board with ${netlist.nIn} inputs and ${netlist.nOut} outputs cannot hold ${k} stored bits.`,
        },
      ],
    };
  }
  if (netlist.elements.some((element) => element.op !== "NAND")) {
    return {
      ok: false,
      issues: [
        {
          code: "MODULE_PIN_MISMATCH",
          severity: "error",
          message:
            "A board with memory is built from NAND gates only; remove the modules.",
        },
      ],
    };
  }

  const nIn = netlist.nIn - k;
  const firstElementSignal = FIRST_INPUT_SIGNAL + netlist.nIn;
  const combinationalEnd = firstElementSignal + netlist.elements.length;
  // The processor reads outputs as the last nOut signals, so next-state output j is here.
  const nextSignal = (j: number): number => combinationalEnd - netlist.nOut + j;

  const latches: Element[] = Array.from({ length: k }, (_, j) => ({
    op: "LATCH",
    d: nextSignal(j),
  }));
  const stored = Array.from(
    { length: k },
    (_, j) => FIRST_INPUT_SIGNAL + nIn + j,
  );
  const inverted = stored.map((_, j) => combinationalEnd + j);
  const elements: Element[] = [
    ...latches,
    ...netlist.elements,
    ...stored.map((s): Element => ({ op: "NAND", a: s, b: s })),
    ...inverted.map((s): Element => ({ op: "NAND", a: s, b: s })),
  ];
  const sequential: Netlist = { nIn, nOut: k, elements };
  const rejected = checkNetlist(sequential);
  if (rejected.length > 0) {
    return {
      ok: false,
      issues: rejected.map((issue) => ({
        code: "TOO_LARGE",
        severity: "error",
        message: `The compiled memory circuit would be rejected: ${issue.message}`,
      })),
    };
  }
  const encoded = encodeNetlist(elements);
  return {
    ok: true,
    netlist: sequential,
    nState: k,
    bytes: toHex(encoded),
    digest: netlistDigest(encoded),
  };
}

/** The board's next state for every stored value and input, worked out on the semantic graph. */
export function sequentialRows(
  circuit: Circuit,
  layout: MemoryLayout,
  nIn: number,
): SequentialRow[] {
  const k = layout.stateBits;
  const rows = semanticRows(circuit, nIn + k);
  return Array.from({ length: 2 ** (nIn + k) }, (_, index) => {
    const state = indexToBits(index % 2 ** k, k);
    const inputs = indexToBits(Math.floor(index / 2 ** k), nIn);
    const packed = [...inputs, ...state].reduce<number>(
      (sum, bit, i) => sum + bit * 2 ** i,
      0,
    );
    const next =
      rows[packed]?.outputs.slice(0, k) ?? state.map((): Signal => null);
    return { index, state, inputs, next };
  });
}

/**
 * Runs the semantic graph and TAP-02 beats of the compiled netlist on every (state, inputs) row:
 * newState must equal the board's next-state outputs, and the outputs the stored bits. A row with a
 * floating next-state pin counts as a mismatch.
 */
export function verifySequential(
  circuit: Circuit,
  compiled: Extract<SequentialCompileResult, { ok: true }>,
  layout: MemoryLayout,
): { equivalent: boolean; mismatchedRows: number[] } {
  const rows = sequentialRows(circuit, layout, compiled.netlist.nIn);
  const mismatchedRows = rows
    .filter((row) => {
      const result = beat(
        compiled.netlist,
        row.state,
        row.inputs,
        () => undefined,
      );
      return (
        row.next.some((bit, j) => bit !== result.newState[j]) ||
        row.state.some((bit, j) => bit !== result.outputs[j])
      );
    })
    .map((row) => row.index);
  return { equivalent: mismatchedRows.length === 0, mismatchedRows };
}

function toHex(bytes: Uint8Array): Hex {
  let digits = "";
  for (const byte of bytes) digits += byte.toString(16).padStart(2, "0");
  return `0x${digits}`;
}
