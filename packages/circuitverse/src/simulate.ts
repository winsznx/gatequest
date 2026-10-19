import type {
  GateElement,
  InputElement,
  OutputElement,
  ScopeModel,
} from "./analyse";
import { evaluateGate } from "./elements";
import type { Bit } from "./report";
import { compareCodeUnits } from "./text";

export interface Cone {
  /** Inputs the selected outputs depend on, in scope Input order (which is also bit order). */
  inputs: InputElement[];
  /** Gates the selected outputs depend on, in file order. */
  gates: GateElement[];
}

export type GateOrder =
  | { ok: true; order: GateElement[] }
  | { ok: false; loop: GateElement[] };

/** Backward closure from the selected outputs' drivers over gate inputs; nothing else is imported. */
export function coneOf(
  model: ScopeModel,
  outputs: readonly OutputElement[],
): Cone {
  const gates = new Map(model.gates.map((gate) => [gate.sid, gate]));
  const needed = new Set<string>();
  const pending = outputs.map((output) => output.source);
  for (let sid = pending.pop(); sid !== undefined; sid = pending.pop()) {
    if (needed.has(sid)) continue;
    needed.add(sid);
    pending.push(...(gates.get(sid)?.sources ?? []));
  }
  return {
    inputs: model.inputs.filter((input) => needed.has(input.sid)),
    gates: model.gates.filter((gate) => needed.has(gate.sid)),
  };
}

/**
 * Kahn's algorithm with the ready set ordered by element id, exactly as cv_import_check.py
 * orders it, because the order fixes which NAND records exist and so the netlist bytes.
 * Gates left over sit on a feedback loop (a gate-level latch) or downstream of one.
 */
export function orderGates(gates: readonly GateElement[]): GateOrder {
  const bySid = new Map(gates.map((gate) => [gate.sid, gate]));
  const waiting = new Map<string, number>();
  const users = new Map<string, string[]>();
  for (const gate of gates) {
    const upstream = gate.sources.filter((source) => bySid.has(source));
    waiting.set(gate.sid, upstream.length);
    for (const source of upstream) {
      users.set(source, [...(users.get(source) ?? []), gate.sid]);
    }
  }

  const ready = gates
    .filter((gate) => waiting.get(gate.sid) === 0)
    .map((gate) => gate.sid)
    .toSorted(compareCodeUnits);
  const order: GateElement[] = [];
  for (let sid = ready.shift(); sid !== undefined; sid = ready.shift()) {
    const gate = bySid.get(sid);
    if (gate !== undefined) order.push(gate);
    for (const user of users.get(sid) ?? []) {
      const left = (waiting.get(user) ?? 0) - 1;
      waiting.set(user, left);
      if (left === 0) insertSorted(ready, user);
    }
  }
  if (order.length === gates.length) return { ok: true, order };
  const stuck = gates.filter((gate) => (waiting.get(gate.sid) ?? 0) > 0);
  return { ok: false, loop: trimDownstream(stuck) };
}

/** CircuitVerse gate semantics over a topological order; `inputs` maps Input sids to bits. */
export function evaluateGates(
  order: readonly GateElement[],
  inputs: ReadonlyMap<string, Bit>,
): Map<string, Bit> {
  const values = new Map(inputs);
  for (const gate of order) {
    const operands = gate.sources.map((source) => {
      const value = values.get(source);
      if (value === undefined) {
        throw new Error(
          `${gate.sid} reads ${source} before it has a value; the gate order is not topological`,
        );
      }
      return value;
    });
    values.set(gate.sid, evaluateGate(gate.op, operands));
  }
  return values;
}

/** The bits of a truth-table row, LSB-first: input k is bit k of `index` (TAP-02 packing). */
export function rowBits(index: number, width: number): Bit[] {
  return Array.from({ length: width }, (_, k) =>
    Math.floor(index / 2 ** k) % 2 === 1 ? 1 : 0,
  );
}

function insertSorted(list: string[], value: string): void {
  const at = list.findIndex((item) => compareCodeUnits(item, value) > 0);
  if (at === -1) list.push(value);
  else list.splice(at, 0, value);
}

/** Drops gates that only sit downstream of a loop, so a message names the loop itself. */
function trimDownstream(stuck: readonly GateElement[]): GateElement[] {
  const members = new Set(stuck.map((gate) => gate.sid));
  for (let changed = true; changed; ) {
    changed = false;
    for (const gate of stuck) {
      if (!members.has(gate.sid)) continue;
      const feedsMember = stuck.some(
        (other) => members.has(other.sid) && other.sources.includes(gate.sid),
      );
      if (!feedsMember) {
        members.delete(gate.sid);
        changed = true;
      }
    }
  }
  return stuck.filter((gate) => members.has(gate.sid));
}
