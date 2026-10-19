import { z } from "zod";
import type { InputElement, OutputElement, ScopeModel } from "./analyse";
import { notice } from "./analyse";
import { readInt } from "./json";
import type { Bit, ImportIssue, TestbenchFailure } from "./report";
import { evaluateGates, orderGates } from "./simulate";
import { count } from "./text";

const numberLike = z.union([z.number(), z.string()]);

const testPortSchema = z.object({
  label: z.string(),
  bitWidth: numberLike.optional(),
  values: z.array(numberLike),
});

/**
 * CircuitVerse testbench data (`testbenchData.testData` in a scope, or a file of them):
 * groups of rows where each input and output column is matched by element label.
 */
export const testDataSchema = z.object({
  type: z.string(),
  title: z.string().optional(),
  groups: z.array(
    z.object({
      label: z.string().optional(),
      inputs: z.array(testPortSchema),
      outputs: z.array(testPortSchema),
      n: numberLike,
    }),
  ),
});

export type CvTestData = z.infer<typeof testDataSchema>;
type TestGroup = CvTestData["groups"][number];
type TestPort = z.infer<typeof testPortSchema>;

export type ReplayOutcome =
  | {
      ok: true;
      rows: number;
      passed: number;
      failures: TestbenchFailure[];
      skipped: ImportIssue[];
    }
  | { ok: false; loop: string[] };

interface Column<T> {
  element: T;
  values: Bit[];
}

/**
 * Replays a combinational testbench on the whole scope, as CircuitVerse runs it: inputs a
 * group leaves out keep their saved state, and every listed output is compared. A group
 * whose labels don't each match exactly one 1-bit element is skipped with a notice rather
 * than guessed at.
 */
export function replayTestData(
  model: ScopeModel,
  data: CvTestData,
): ReplayOutcome {
  const ordered = orderGates(model.gates);
  if (!ordered.ok) {
    return { ok: false, loop: ordered.loop.map((gate) => gate.sid) };
  }
  let rows = 0;
  let passed = 0;
  const failures: TestbenchFailure[] = [];
  const skipped: ImportIssue[] = [];

  for (const [position, group] of data.groups.entries()) {
    const name = group.label ?? `Group ${position + 1}`;
    const prepared = prepareGroup(model, group);
    if (!prepared.ok) {
      skipped.push(
        notice(
          "TESTBENCH_SKIPPED",
          `Skipped testbench group "${name}": ${prepared.reason}.`,
        ),
      );
      continue;
    }
    const { length, inputs, outputs } = prepared;
    for (let row = 0; row < length; row++) {
      const assignment = new Map(
        model.inputs.map((input) => [input.sid, input.state] as const),
      );
      for (const column of inputs) {
        assignment.set(column.element.sid, column.values[row] ?? 0);
      }
      const values = evaluateGates(ordered.order, assignment);
      const expected = outputs.map((column) => column.values[row] ?? 0);
      const actual = outputs.map(
        (column) => values.get(column.element.source) ?? 0,
      );
      rows += 1;
      if (expected.every((bit, i) => bit === actual[i])) passed += 1;
      else failures.push({ group: name, row, expected, actual });
    }
  }
  return { ok: true, rows, passed, failures, skipped };
}

function prepareGroup(
  model: ScopeModel,
  group: TestGroup,
):
  | {
      ok: true;
      length: number;
      inputs: Column<InputElement>[];
      outputs: Column<OutputElement>[];
    }
  | { ok: false; reason: string } {
  const length = readInt(group.n);
  if (length === undefined || length < 0) {
    return { ok: false, reason: "its row count isn't a whole number" };
  }
  const inputs: Column<InputElement>[] = [];
  for (const port of group.inputs) {
    const column = columnOf(port, model.inputs, "input", length);
    if (!column.ok) return column;
    inputs.push(column.value);
  }
  const outputs: Column<OutputElement>[] = [];
  for (const port of group.outputs) {
    const column = columnOf(port, model.outputs, "output", length);
    if (!column.ok) return column;
    outputs.push(column.value);
  }
  return { ok: true, length, inputs, outputs };
}

function columnOf<T extends { label: string | null }>(
  port: TestPort,
  elements: readonly T[],
  noun: "input" | "output",
  length: number,
): { ok: true; value: Column<T> } | { ok: false; reason: string } {
  const matches = elements.filter((element) => element.label === port.label);
  const [element] = matches;
  if (element === undefined || matches.length > 1) {
    return {
      ok: false,
      reason: `the label "${port.label}" matches ${count(matches.length, noun)}, not exactly one`,
    };
  }
  const width = port.bitWidth === undefined ? 1 : readInt(port.bitWidth);
  if (width !== 1) {
    return {
      ok: false,
      reason: `"${port.label}" is ${port.bitWidth} bits wide, and only 1-bit columns can be replayed`,
    };
  }
  if (port.values.length < length) {
    return {
      ok: false,
      reason: `"${port.label}" has ${count(port.values.length, "value")} for ${count(length, "row")}`,
    };
  }
  const values: Bit[] = [];
  for (const raw of port.values.slice(0, length)) {
    const value = readInt(raw);
    if (value !== 0 && value !== 1) {
      return {
        ok: false,
        reason: `"${port.label}" holds ${JSON.stringify(raw)}, which isn't 0 or 1`,
      };
    }
    values.push(value);
  }
  return { ok: true, value: { element, values } };
}
