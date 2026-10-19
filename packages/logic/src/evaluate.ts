import { type Bit, indexToBits } from "@gatequest/tapeout";
import { LogicError } from "./errors";
import {
  buildGraph,
  hasSelfLoop,
  soleDriver,
  stronglyConnected,
} from "./graph";
import { usableTruthTable } from "./module-binding";
import { pinKey } from "./pins";
import type {
  Circuit,
  CircuitNode,
  Evaluation,
  MissionCheck,
  MissionRowResult,
  Signal,
  TruthTableRow,
} from "./types";
import { validate } from "./validate";

/** 65,536 rows, the same bound as tapeout's truthTable, so a table never stalls a render. */
const MAX_TABLE_INPUTS = 16;

interface PinSource {
  key: string;
  /** pinKey of the single pin driving this one; undefined when unconnected or driven twice. */
  driver: string | undefined;
}

interface NodeStep {
  node: CircuitNode;
  inputs: PinSource[];
  outputs: string[];
  table: readonly (readonly Bit[])[] | undefined;
}

type Step =
  | { cyclic: false; step: NodeStep }
  | { cyclic: true; steps: NodeStep[] };

interface Plan {
  steps: Step[];
  inputCount: number;
  /** pinKey of the OUTPUT pin read for each output index. */
  outputs: (string | undefined)[];
}

export function evaluate(circuit: Circuit, inputs: readonly Bit[]): Evaluation {
  return run(prepare(circuit), inputs);
}

export function truthTable(circuit: Circuit): TruthTableRow[] {
  const plan = prepare(circuit);
  return rowsOf(plan, plan.inputCount);
}

/**
 * Runs every case of a mission. Rows cover the wider of the circuit's inputs and
 * the expected table, so a missing or extra input shows up as a failing row.
 */
export function checkMission(
  circuit: Circuit,
  expected: Bit[][],
): MissionCheck {
  const plan = prepare(circuit);
  const width = Math.max(plan.inputCount, bitsFor(expected.length));
  const rows = rowsOf(plan, width).map((row): MissionRowResult => {
    const want = expected[row.index] ?? [];
    const pass =
      want.length > 0 &&
      row.outputs.length === want.length &&
      row.outputs.every((value, i) => value !== null && value === want[i]);
    return { ...row, expected: [...want], pass };
  });
  const firstFailingIndex = rows.find((row) => !row.pass)?.index ?? null;
  const blocked = validate(circuit).some((issue) => issue.severity === "error");
  return {
    passed: firstFailingIndex === null && !blocked,
    rows,
    firstFailingIndex,
  };
}

/** Semantic outputs for every packed input of `width` bits; verifyCompiled() compares against these. */
export function semanticRows(circuit: Circuit, width: number): TruthTableRow[] {
  return rowsOf(prepare(circuit), width);
}

function rowsOf(plan: Plan, width: number): TruthTableRow[] {
  if (width > MAX_TABLE_INPUTS) {
    throw new LogicError(
      "TOO_LARGE",
      `A truth table for ${width} inputs would have ${2 ** width} rows; the limit is ${MAX_TABLE_INPUTS} inputs.`,
    );
  }
  return Array.from({ length: 2 ** width }, (_, index): TruthTableRow => {
    const inputs = indexToBits(index, width);
    return { index, inputs, outputs: run(plan, inputs).outputs };
  });
}

function prepare(circuit: Circuit): Plan {
  const graph = buildGraph(circuit);
  const stepFor = (node: CircuitNode): NodeStep => {
    const pins = graph.pins.get(node.id) ?? { inputs: [], outputs: [] };
    return {
      node,
      inputs: pins.inputs.map((pin) => {
        const driver = soleDriver(graph, { node: node.id, pin });
        return {
          key: pinKey({ node: node.id, pin }),
          driver: driver === undefined ? undefined : pinKey(driver),
        };
      }),
      outputs: pins.outputs.map((pin) => pinKey({ node: node.id, pin })),
      table: node.kind === "MODULE" ? usableTruthTable(node.module) : undefined,
    };
  };

  const steps = stronglyConnected(graph)
    .toReversed()
    .map((component): Step => {
      const members = component
        .map((id) => graph.byId.get(id))
        .filter((node): node is CircuitNode => node !== undefined)
        .map(stepFor);
      const [only] = members;
      return members.length === 1 &&
        only !== undefined &&
        !hasSelfLoop(graph, only.node.id)
        ? { cyclic: false, step: only }
        : { cyclic: true, steps: members };
    });

  const outputNodes = graph.nodes.filter((node) => node.kind === "OUTPUT");
  const outputs: (string | undefined)[] = outputNodes.map(() => undefined);
  for (const node of outputNodes) {
    if (
      !isSlot(node.index, outputs.length) ||
      outputs[node.index] !== undefined
    ) {
      continue;
    }
    outputs[node.index] = pinKey({ node: node.id, pin: "in" });
  }

  return {
    steps,
    inputCount: graph.nodes.filter((node) => node.kind === "INPUT").length,
    outputs,
  };
}

/** Components run upstream first; every node on a loop reads as floating so evaluation always ends. */
function run(plan: Plan, inputs: readonly Bit[]): Evaluation {
  const pins: Record<string, Signal> = {};
  const read = (key: string | undefined): Signal =>
    key === undefined ? null : (pins[key] ?? null);

  for (const entry of plan.steps) {
    if (entry.cyclic) {
      for (const step of entry.steps) {
        for (const key of step.outputs) pins[key] = null;
      }
      for (const step of entry.steps) {
        for (const pin of step.inputs) pins[pin.key] = read(pin.driver);
      }
      continue;
    }
    const { step } = entry;
    const values = step.inputs.map((pin) => {
      const value = read(pin.driver);
      pins[pin.key] = value;
      return value;
    });
    const results = outputsOf(step, values, inputs);
    for (const [i, key] of step.outputs.entries()) {
      pins[key] = results[i] ?? null;
    }
  }

  return {
    inputs: Array.from({ length: plan.inputCount }, (_, i) => inputs[i] ?? 0),
    outputs: plan.outputs.map((key) => read(key)),
    pins,
  };
}

function outputsOf(
  step: NodeStep,
  values: readonly Signal[],
  inputs: readonly Bit[],
): Signal[] {
  switch (step.node.kind) {
    case "INPUT":
      return [inputs[step.node.index] ?? 0];
    case "OUTPUT":
      return [];
    case "NAND":
      return [nand(values[0] ?? null, values[1] ?? null)];
    case "MODULE":
      return lookup(step.table, step.outputs.length, values);
  }
}

function nand(a: Signal, b: Signal): Signal {
  if (a === 0 || b === 0) return 1;
  if (a === 1 && b === 1) return 0;
  return null;
}

/**
 * Reads a module's truth table. With floating inputs it tries every value they
 * could take and keeps an output bit only where all candidates agree.
 */
function lookup(
  table: readonly (readonly Bit[])[] | undefined,
  outputCount: number,
  values: readonly Signal[],
): Signal[] {
  const unknown: Signal[] = Array.from({ length: outputCount }, () => null);
  if (table === undefined) return unknown;

  let fixed = 0;
  const floating: number[] = [];
  for (const [i, value] of values.entries()) {
    if (value === null) floating.push(i);
    else if (value === 1) fixed |= 1 << i;
  }

  let agreed: Signal[] | undefined;
  for (let choice = 0; choice < 2 ** floating.length; choice += 1) {
    let row = fixed;
    for (const [j, position] of floating.entries()) {
      if ((choice >> j) & 1) row |= 1 << position;
    }
    const bits = table[row] ?? [];
    agreed =
      agreed === undefined
        ? unknown.map((_, i) => bits[i] ?? null)
        : agreed.map((value, i) => (value === bits[i] ? value : null));
    if (agreed.every((value) => value === null)) break;
  }
  return agreed ?? unknown;
}

function isSlot(index: number, length: number): boolean {
  return Number.isInteger(index) && index >= 0 && index < length;
}

/** Input bits needed to index `rows` rows: 4 rows need 2 bits. */
function bitsFor(rows: number): number {
  let width = 0;
  while (2 ** width < rows) width += 1;
  return width;
}
