import type {
  Circuit,
  CircuitNode,
  PinRef,
  Point,
  Wire,
} from "@gatequest/logic";
import type { GateOp } from "./elements";

/** Signals 0 and 1 are the constants; input k is signal 2 + k (TAP-02 §2). */
const FIRST_INPUT_SIGNAL = 2;

export interface NandRecord {
  /** Operand signals in TAP-02 numbering, smaller first. */
  a: number;
  b: number;
  /** sid of the CircuitVerse element this NAND belongs to. */
  owner: string;
  step: string;
}

export interface LowerGate {
  sid: string;
  op: GateOp;
  sources: readonly string[];
}

export interface LowerOutput {
  sid: string;
  source: string;
}

export interface CircuitPort {
  name: string;
  label: string;
  position: Point;
}

/**
 * Lowers gates (in topological order) to NAND records exactly as cv_import_check.py does,
 * so the same file and selection always give the same netlist bytes:
 *
 * - NOT a = NAND(a, a), memoised per signal; AND2 = NOT(NAND); OR2 = NAND(NOT a, NOT b);
 *   XOR2 = the four-NAND XOR; k-input AND, OR and XOR fold left; k-input NAND is
 *   NAND(AND(x0..x[k-2]), x[k-1]); NOR and XNOR invert OR and XOR.
 * - Every NAND is hash-consed on its sorted operands, so gates share identical NANDs.
 * - The processor reads outputs as the last nOut signals, so each output gets an unshared
 *   copy of its driving NAND appended in output order (an output wired straight to an
 *   input gets NOT(NOT(input))), and records nothing reaches are then dropped.
 */
export function lowerToNand(
  inputs: readonly string[],
  outputs: readonly LowerOutput[],
  order: readonly LowerGate[],
): NandRecord[];
/**
 * With `maxRecords`, lowering stops and returns null as soon as it has made more records
 * than that, so a huge selection costs no more than a small one to refuse.
 */
export function lowerToNand(
  inputs: readonly string[],
  outputs: readonly LowerOutput[],
  order: readonly LowerGate[],
  maxRecords: number,
): NandRecord[] | null;
export function lowerToNand(
  inputs: readonly string[],
  outputs: readonly LowerOutput[],
  order: readonly LowerGate[],
  maxRecords = Number.POSITIVE_INFINITY,
): NandRecord[] | null {
  try {
    return lowerAll(inputs, outputs, order, maxRecords);
  } catch (thrown) {
    if (thrown instanceof RecordLimitReached) return null;
    throw thrown;
  }
}

/** Thrown inside lowering only, to stop it at the record limit. */
class RecordLimitReached extends Error {}

function lowerAll(
  inputs: readonly string[],
  outputs: readonly LowerOutput[],
  order: readonly LowerGate[],
  maxRecords: number,
): NandRecord[] {
  const firstGate = FIRST_INPUT_SIGNAL + inputs.length;
  const signal = new Map(
    inputs.map((sid, k) => [sid, FIRST_INPUT_SIGNAL + k] as const),
  );
  const records: NandRecord[] = [];
  const shared = new Map<string, number>();
  const inverted = new Map<number, number>();

  const nand = (
    a: number,
    b: number,
    owner: string,
    step: string,
    share = true,
  ): number => {
    const low = Math.min(a, b);
    const high = Math.max(a, b);
    const key = `${low},${high}`;
    const existing = share ? shared.get(key) : undefined;
    if (existing !== undefined) return existing;
    if (records.length >= maxRecords) throw new RecordLimitReached();
    records.push({ a: low, b: high, owner, step });
    const produced = firstGate + records.length - 1;
    if (share) shared.set(key, produced);
    return produced;
  };
  const not = (a: number, owner: string): number => {
    const existing = inverted.get(a);
    if (existing !== undefined) return existing;
    const produced = nand(a, a, owner, "not");
    inverted.set(a, produced);
    return produced;
  };
  const and2 = (a: number, b: number, owner: string): number =>
    not(nand(a, b, owner, "nand"), owner);
  const or2 = (a: number, b: number, owner: string): number => {
    const notA = not(a, owner);
    const notB = not(b, owner);
    return nand(notA, notB, owner, "or");
  };
  const xor2 = (a: number, b: number, owner: string): number => {
    const both = nand(a, b, owner, "x0");
    const left = nand(a, both, owner, "x1");
    const right = nand(b, both, owner, "x2");
    return nand(left, right, owner, "x3");
  };
  const firstOf = (operands: readonly number[], owner: string): number => {
    const [first] = operands;
    if (first === undefined) throw invariant(`${owner} has no inputs`);
    return first;
  };
  const fold = (
    combine: (a: number, b: number, owner: string) => number,
    operands: readonly number[],
    owner: string,
  ): number =>
    operands
      .slice(1)
      .reduce(
        (acc, operand) => combine(acc, operand, owner),
        firstOf(operands, owner),
      );
  const signalOf = (sid: string): number => {
    const value = signal.get(sid);
    if (value === undefined) throw invariant(`${sid} has no signal yet`);
    return value;
  };
  const lowerGate = (
    op: GateOp,
    operands: readonly number[],
    owner: string,
  ): number => {
    switch (op) {
      case "NOT":
        return not(firstOf(operands, owner), owner);
      case "AND":
        return fold(and2, operands, owner);
      case "NAND": {
        const last = operands.at(-1);
        if (last === undefined) throw invariant(`${owner} has no inputs`);
        const rest = fold(and2, operands.slice(0, -1), owner);
        return nand(rest, last, owner, "nand");
      }
      case "OR":
        return fold(or2, operands, owner);
      case "NOR":
        return not(fold(or2, operands, owner), owner);
      case "XOR":
        return fold(xor2, operands, owner);
      case "XNOR":
        return not(fold(xor2, operands, owner), owner);
    }
  };

  for (const gate of order) {
    signal.set(
      gate.sid,
      lowerGate(gate.op, gate.sources.map(signalOf), gate.sid),
    );
  }

  const buffered = new Map<number, number>();
  for (const output of outputs) {
    const source = signalOf(output.source);
    if (source < firstGate && !buffered.has(source)) {
      buffered.set(source, nand(source, source, output.sid, "buf0"));
    }
  }
  const finals = outputs.map((output) => {
    const source = signalOf(output.source);
    if (source >= firstGate) {
      const driving = records[source - firstGate];
      if (driving === undefined) throw invariant(`no record for ${source}`);
      return nand(driving.a, driving.b, output.source, "out", false);
    }
    const buffer = buffered.get(source);
    if (buffer === undefined) throw invariant(`no buffer for ${source}`);
    return nand(buffer, buffer, output.sid, "out", false);
  });

  const live = new Set(finals);
  for (let index = records.length - 1; index >= 0; index--) {
    const record = records[index];
    if (record === undefined || !live.has(firstGate + index)) continue;
    for (const operand of [record.a, record.b]) {
      if (operand >= firstGate) live.add(operand);
    }
  }
  const renumbered = new Map<number, number>();
  const renumber = (operand: number): number =>
    operand < firstGate ? operand : (renumbered.get(operand) ?? operand);
  const kept: NandRecord[] = [];
  for (const [index, record] of records.entries()) {
    const produced = firstGate + index;
    if (!live.has(produced)) continue;
    renumbered.set(produced, firstGate + kept.length);
    kept.push({ ...record, a: renumber(record.a), b: renumber(record.b) });
  }
  return kept;
}

export function inputNodeId(k: number): string {
  return `input-${k + 1}`;
}

export function outputNodeId(k: number): string {
  return `output-${k + 1}`;
}

export function nandNodeId(j: number): string {
  return `nand-${j + 1}`;
}

/**
 * One NAND node per record, in record order, with pin a on the smaller operand. The last
 * outputs.length records drive the outputs and nothing reads them, so logic.compile
 * schedules them last and the compiled bytes equal the records byte for byte.
 */
export function buildCircuit(spec: {
  id: string;
  name: string;
  inputs: readonly CircuitPort[];
  outputs: readonly CircuitPort[];
  records: readonly NandRecord[];
  nandPositions: readonly Point[];
}): Circuit {
  const { inputs, outputs, records } = spec;
  const firstGate = FIRST_INPUT_SIGNAL + inputs.length;
  const driver = (operand: number): PinRef =>
    operand < firstGate
      ? { node: inputNodeId(operand - FIRST_INPUT_SIGNAL), pin: "out" }
      : { node: nandNodeId(operand - firstGate), pin: "out" };

  const nodes: CircuitNode[] = [
    ...inputs.map(
      (port, k): CircuitNode => ({
        id: inputNodeId(k),
        kind: "INPUT",
        name: port.name,
        label: port.label,
        index: k,
        position: port.position,
      }),
    ),
    ...records.map(
      (_, j): CircuitNode => ({
        id: nandNodeId(j),
        kind: "NAND",
        position: spec.nandPositions[j] ?? { x: 0, y: 0 },
      }),
    ),
    ...outputs.map(
      (port, k): CircuitNode => ({
        id: outputNodeId(k),
        kind: "OUTPUT",
        name: port.name,
        label: port.label,
        index: k,
        position: port.position,
      }),
    ),
  ];

  const wires: Wire[] = [];
  const connect = (from: PinRef, to: PinRef): void => {
    wires.push({ id: `wire-${wires.length + 1}`, from, to });
  };
  for (const [j, record] of records.entries()) {
    connect(driver(record.a), { node: nandNodeId(j), pin: "a" });
    connect(driver(record.b), { node: nandNodeId(j), pin: "b" });
  }
  const firstFinal = records.length - outputs.length;
  for (const k of outputs.keys()) {
    connect(
      { node: nandNodeId(firstFinal + k), pin: "out" },
      { node: outputNodeId(k), pin: "in" },
    );
  }

  return { schemaVersion: 1, id: spec.id, name: spec.name, nodes, wires };
}

function invariant(detail: string): Error {
  return new Error(
    `NAND lowering reached an impossible state (${detail}). This is an importer bug.`,
  );
}
