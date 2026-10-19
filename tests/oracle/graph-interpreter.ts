/**
 * Reference semantics for the editor's circuit graph, written from the type
 * definitions alone: memoised recursion from each pin back to its driver.
 * It throws on anything a valid fixture must not contain (floating pins,
 * cycles, two drivers on one pin, modules without a cached table).
 */
import type { Bit } from "./boolean-oracle";
import { nand, rowIndex } from "./boolean-oracle";
import type { Circuit, CircuitNode, PinRef } from "./subjects";

export interface GraphRun {
  /** Output values in OUTPUT.index order. */
  outputs: Bit[];
  /** Every pin of every node, keyed `${node}:${pin}` as logic.pinKey documents. */
  pins: Map<string, Bit>;
}

/**
 * How the compiler rules in docs/ARCHITECTURE.md must lay out the outputs:
 * - "unbuffered": every output is driven by an element whose outputs map exactly,
 *   consecutively and in pin order onto outputs, and no element in the cone reads an
 *   output-driving element, so scheduling those elements last needs no buffer.
 * - "buffer-required": an output is wired from an input or shares its driver pin with
 *   another output; no order of elements can make those the last signals.
 * - "buffer-by-contract": an output-driving element feeds another element. The contract
 *   buffers here, although some of these graphs have a buffer-free order (an output
 *   driver read only by a later output driver), so only the semantics are asserted.
 */
export type OutputLayoutKind =
  | "unbuffered"
  | "buffer-required"
  | "buffer-by-contract";

export interface OutputLayout {
  /** NAND and MODULE nodes in the fan-in cone of some output: what the compiler may publish. */
  cone: Set<string>;
  kind: OutputLayoutKind;
}

type OutputNode = Extract<CircuitNode, { kind: "OUTPUT" }>;

export class OracleGraphError extends Error {
  override name = "OracleGraphError";
}

const keyOf = (ref: PinRef): string => `${ref.node}:${ref.pin}`;

function inputPinsOf(node: CircuitNode): string[] {
  switch (node.kind) {
    case "INPUT":
      return [];
    case "OUTPUT":
      return ["in"];
    case "NAND":
      return ["a", "b"];
    case "MODULE":
      return Array.from({ length: node.module.nIn }, (_, i) => `i${i}`);
  }
}

function outputPinsOf(node: CircuitNode): string[] {
  switch (node.kind) {
    case "INPUT":
    case "NAND":
      return ["out"];
    case "OUTPUT":
      return [];
    case "MODULE":
      return Array.from({ length: node.module.nOut }, (_, i) => `o${i}`);
  }
}

class CircuitIndex {
  readonly nodes = new Map<string, CircuitNode>();
  readonly driverOf = new Map<string, PinRef>();
  readonly outputs: OutputNode[];

  constructor(circuit: Circuit) {
    for (const node of circuit.nodes) {
      if (this.nodes.has(node.id)) {
        throw new OracleGraphError(
          `${circuit.name}: duplicate node id ${node.id}`,
        );
      }
      this.nodes.set(node.id, node);
    }
    for (const wire of circuit.wires) {
      const target = keyOf(wire.to);
      if (this.driverOf.has(target)) {
        throw new OracleGraphError(
          `${circuit.name}: pin ${target} has two drivers`,
        );
      }
      this.driverOf.set(target, wire.from);
    }
    this.outputs = circuit.nodes
      .filter((node): node is OutputNode => node.kind === "OUTPUT")
      .sort((left, right) => left.index - right.index);
    this.outputs.forEach((node, position) => {
      if (node.index !== position) {
        throw new OracleGraphError(
          `${circuit.name}: OUTPUT indices must be 0..n-1, found ${node.index} at position ${position}`,
        );
      }
    });
  }

  node(id: string): CircuitNode {
    const node = this.nodes.get(id);
    if (!node) throw new OracleGraphError(`wire refers to unknown node ${id}`);
    return node;
  }

  driver(node: string, pin: string): PinRef {
    const driver = this.driverOf.get(`${node}:${pin}`);
    if (!driver)
      throw new OracleGraphError(`pin ${node}:${pin} is not connected`);
    return driver;
  }
}

export function interpretCircuit(
  circuit: Circuit,
  inputs: readonly Bit[],
): GraphRun {
  const index = new CircuitIndex(circuit);
  const values = new Map<string, Bit>();
  const inProgress = new Set<string>();

  const readInputPin = (node: string, pin: string): Bit => {
    const value = readOutputPin(index.driver(node, pin));
    values.set(`${node}:${pin}`, value);
    return value;
  };

  const readOutputPin = (ref: PinRef): Bit => {
    const key = keyOf(ref);
    const known = values.get(key);
    if (known !== undefined) return known;
    if (inProgress.has(key)) throw new OracleGraphError(`cycle through ${key}`);
    inProgress.add(key);
    const value = computeOutput(index.node(ref.node), ref.pin);
    inProgress.delete(key);
    values.set(key, value);
    return value;
  };

  const computeOutput = (node: CircuitNode, pin: string): Bit => {
    if (!outputPinsOf(node).includes(pin)) {
      throw new OracleGraphError(
        `${node.kind} ${node.id} has no output pin ${pin}`,
      );
    }
    switch (node.kind) {
      case "INPUT": {
        const value = inputs[node.index];
        if (value === undefined) {
          throw new OracleGraphError(`no value for input index ${node.index}`);
        }
        return value;
      }
      case "NAND":
        return nand(readInputPin(node.id, "a"), readInputPin(node.id, "b"));
      case "MODULE": {
        const table = node.module.truthTable;
        if (!table) {
          throw new OracleGraphError(
            `module ${node.id} has no cached truth table`,
          );
        }
        const row = inputPinsOf(node).map((inputPin) =>
          readInputPin(node.id, inputPin),
        );
        const value = table[rowIndex(row)]?.[Number(pin.slice(1))];
        if (value === undefined) {
          throw new OracleGraphError(
            `module ${node.id} truth table has no entry for ${pin}`,
          );
        }
        return value;
      }
      case "OUTPUT":
        throw new OracleGraphError(`OUTPUT ${node.id} drives nothing`);
    }
  };

  for (const node of circuit.nodes) {
    for (const pin of outputPinsOf(node)) readOutputPin({ node: node.id, pin });
    for (const pin of inputPinsOf(node)) readInputPin(node.id, pin);
  }
  const outputs = index.outputs.map((node) => readInputPin(node.id, "in"));
  return { outputs, pins: values };
}

export function analyzeOutputs(circuit: Circuit): OutputLayout {
  const index = new CircuitIndex(circuit);
  const drivers = index.outputs.map((node) => index.driver(node.id, "in"));

  const cone = new Set<string>();
  const pending = drivers.map((driver) => driver.node);
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    const node = index.node(id);
    if (node.kind === "INPUT" || cone.has(id)) continue;
    cone.add(id);
    for (const pin of inputPinsOf(node))
      pending.push(index.driver(id, pin).node);
  }

  const sharedDriver = new Set(drivers.map(keyOf)).size !== drivers.length;
  const fromInput = drivers.some(
    (driver) => index.node(driver.node).kind === "INPUT",
  );
  if (sharedDriver || fromInput) return { cone, kind: "buffer-required" };

  const exactTiling = drivers.every((driver, outputIndex) => {
    const node = index.node(driver.node);
    if (node.kind !== "NAND" && node.kind !== "MODULE") return false;
    const pins = outputPinsOf(node);
    const pinIndex = pins.indexOf(driver.pin);
    if (pinIndex === -1) return false;
    const start = outputIndex - pinIndex;
    return pins.every((pin, offset) => {
      const other = drivers[start + offset];
      return (
        other !== undefined && other.node === driver.node && other.pin === pin
      );
    });
  });
  const driverNodes = new Set(drivers.map((driver) => driver.node));
  const coneReadsADriver = [...cone].some((id) =>
    inputPinsOf(index.node(id)).some((pin) =>
      driverNodes.has(index.driver(id, pin).node),
    ),
  );

  return {
    cone,
    kind:
      exactTiling && !coneReadsADriver ? "unbuffered" : "buffer-by-contract",
  };
}
