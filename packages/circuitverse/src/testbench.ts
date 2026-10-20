import { z } from "zod";
import {
  type GateElement,
  notice,
  type PortRecord,
  type ScopeWiring,
} from "./analyse";
import { readInt } from "./json";
import type { Bit, ImportIssue, TestbenchFailure } from "./report";
import { evaluateGates, orderGates } from "./simulate";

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
type TestPort = z.infer<typeof testPortSchema>;

export type ReplayOutcome =
  | {
      ok: true;
      rows: number;
      passed: number;
      failures: TestbenchFailure[];
      skipped: ImportIssue[];
    }
  | { ok: false; kind: "loop"; loop: GateElement[] }
  /** The outputs the testbench checks depend on parts that can't be imported. */
  | { ok: false; kind: "blocked"; issues: ImportIssue[] }
  /** CircuitVerse would refuse or stop this testbench, or it uses values a 1-bit replay can't hold. */
  | { ok: false; kind: "refused"; reason: string };

interface Bound {
  inputs: Map<string, PortRecord>;
  outputs: Map<string, PortRecord>;
}

/**
 * Replays a combinational testbench the way CircuitVerse's testbench.js runs it:
 *
 * - validate(): the first group's labels must be distinct, the circuit's non-empty Input and
 *   Output labels must be distinct, and every label must match an element, all after trim().
 * - runAll(): columns are bound by the first group's labels. Each case sets the inputs its
 *   group lists with parseInt(value, 2); inputs it leaves out keep their last value. Every
 *   output of the first group is read as dec2bin(value, bitWidth), a string such as "1", and
 *   compared with the saved value using !==, so a value saved as the number 1 never passes.
 */
export function replayTestData(
  wiring: ScopeWiring,
  data: CvTestData,
): ReplayOutcome {
  const [first] = data.groups;
  if (first === undefined) {
    return { ok: false, kind: "refused", reason: "it has no groups" };
  }
  const bound = bindColumns(wiring, first);
  if ("reason" in bound) return { ok: false, kind: "refused", ...bound };

  const checked = [...bound.outputs.values()];
  const resolved = wiring.cone(checked.map((output) => output.sid));
  if (!resolved.ok) {
    return { ok: false, kind: "blocked", issues: resolved.issues };
  }
  const { model } = resolved;
  const ordered = orderGates(model.gates);
  if (!ordered.ok) return { ok: false, kind: "loop", loop: ordered.loop };
  const sourceOf = new Map(
    model.outputs.map((output) => [output.sid, output.source]),
  );

  const state = new Map<string, Bit>(
    wiring.inputs.flatMap((input) => {
      const saved = model.inputs.find((element) => element.sid === input.sid);
      return saved === undefined ? [] : [[input.sid, saved.state] as const];
    }),
  );
  let rows = 0;
  let passed = 0;
  const failures: TestbenchFailure[] = [];
  const skipped: ImportIssue[] = [];

  for (const [position, group] of data.groups.entries()) {
    const name = group.label ?? `Group ${position + 1}`;
    const length = readInt(group.n);
    if (length === undefined || length < 0) {
      skipped.push(
        notice(
          "TESTBENCH_SKIPPED",
          `Skipped testbench group "${name}": its row count isn't a whole number.`,
        ),
      );
      continue;
    }
    const expectedColumns: { label: string; port: TestPort }[] = [];
    for (const label of bound.outputs.keys()) {
      const port = group.outputs.find(
        (output) => output.label.trim() === label,
      );
      if (port === undefined) {
        return {
          ok: false,
          kind: "refused",
          reason: `group "${name}" has no "${label}" column, which CircuitVerse's runner stops on`,
        };
      }
      expectedColumns.push({ label, port });
    }
    for (let row = 0; row < length; row++) {
      for (const port of group.inputs) {
        const input = bound.inputs.get(port.label.trim());
        if (input === undefined) {
          return {
            ok: false,
            kind: "refused",
            reason: `group "${name}" sets "${port.label}", which the first group doesn't list, and CircuitVerse's runner stops on that`,
          };
        }
        const raw = port.values[row];
        const value = Number.parseInt(String(raw), 2);
        if (value !== 0 && value !== 1) {
          return {
            ok: false,
            kind: "refused",
            reason: `group "${name}" sets "${port.label}" to ${raw === undefined ? "nothing" : JSON.stringify(raw)} in row ${row + 1}, which isn't 0 or 1`,
          };
        }
        state.set(input.sid, value);
      }
      const values = evaluateGates(ordered.order, state);
      const actual = expectedColumns.map(({ label }): Bit => {
        const sid = bound.outputs.get(label)?.sid ?? "";
        return values.get(sourceOf.get(sid) ?? "") ?? 0;
      });
      const expected = expectedColumns.map(
        ({ port }) => port.values[row] ?? null,
      );
      rows += 1;
      if (expected.every((value, i) => value === String(actual[i]))) {
        passed += 1;
      } else {
        failures.push({ group: name, row, expected, actual });
      }
    }
  }
  return { ok: true, rows, passed, failures, skipped };
}

/** CircuitVerse's validate() and bindIO() on the first group; a reason when it would refuse. */
function bindColumns(
  wiring: ScopeWiring,
  first: CvTestData["groups"][number],
): Bound | { reason: string } {
  const listed = [...first.inputs, ...first.outputs].map((port) =>
    port.label.trim(),
  );
  const repeatedColumn = repeated(listed);
  if (repeatedColumn !== undefined) {
    return {
      reason: `it lists "${repeatedColumn}" more than once, and CircuitVerse refuses duplicate identifiers`,
    };
  }
  const named = [...wiring.inputs, ...wiring.outputs]
    .map((element) => (element.label ?? "").trim())
    .filter((label) => label !== "");
  const repeatedLabel = repeated(named);
  if (repeatedLabel !== undefined) {
    return {
      reason: `the circuit labels more than one input or output "${repeatedLabel}", and CircuitVerse refuses to run a testbench then`,
    };
  }
  const bind = (
    ports: readonly TestPort[],
    elements: readonly PortRecord[],
    noun: "input" | "output",
  ): Map<string, PortRecord> | { reason: string } => {
    const bound = new Map<string, PortRecord>();
    for (const port of ports) {
      const label = port.label.trim();
      const element = elements.find(
        (candidate) => (candidate.label ?? "").trim() === label,
      );
      if (element === undefined) {
        return {
          reason: `no ${noun} of the circuit is labelled "${label}"`,
        };
      }
      if (element.fault !== null) {
        return {
          reason: `${noun} "${label}" can't be imported (${element.fault.message})`,
        };
      }
      if (port.bitWidth !== 1) {
        return {
          reason: `the testbench gives "${label}" a bit width of ${JSON.stringify(port.bitWidth ?? null)}, and CircuitVerse only matches a 1-bit ${noun} with the number 1`,
        };
      }
      bound.set(label, element);
    }
    return bound;
  };
  const inputs = bind(first.inputs, wiring.inputs, "input");
  if ("reason" in inputs) return inputs;
  const outputs = bind(first.outputs, wiring.outputs, "output");
  if ("reason" in outputs) return outputs;
  return { inputs, outputs };
}

function repeated(values: readonly string[]): string | undefined {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) return value;
    seen.add(value);
  }
  return undefined;
}
