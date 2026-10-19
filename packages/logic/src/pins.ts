import { MAX_MODULE_PINS } from "./limits";
import type {
  Circuit,
  CircuitNode,
  NodeId,
  NodeKind,
  PinDirection,
  PinName,
  PinRef,
} from "./types";

const ID_PREFIX: Record<NodeKind, string> = {
  INPUT: "input",
  OUTPUT: "output",
  NAND: "nand",
  MODULE: "module",
};

export function pinKey(ref: PinRef): string {
  return `${ref.node}:${ref.pin}`;
}

export function pinsOf(node: CircuitNode): {
  inputs: PinName[];
  outputs: PinName[];
} {
  switch (node.kind) {
    case "INPUT":
      return { inputs: [], outputs: ["out"] };
    case "OUTPUT":
      return { inputs: ["in"], outputs: [] };
    case "NAND":
      return { inputs: ["a", "b"], outputs: ["out"] };
    case "MODULE":
      return {
        inputs: numberedPins("i", node.module.nIn),
        outputs: numberedPins("o", node.module.nOut),
      };
  }
}

export function pinDirection(
  node: CircuitNode,
  pin: PinName,
): PinDirection | undefined {
  const { inputs, outputs } = pinsOf(node);
  if (inputs.includes(pin)) return "in";
  if (outputs.includes(pin)) return "out";
  return undefined;
}

/**
 * Ids that wires name count as taken: a new part under the id of a deleted one
 * would bring the wires left from that part back to life.
 */
export function nextNodeId(circuit: Circuit, kind: NodeKind): NodeId {
  const prefix = ID_PREFIX[kind];
  const taken = new Set([
    ...circuit.nodes.map((node) => node.id),
    ...circuit.wires.flatMap((wire) => [wire.from.node, wire.to.node]),
  ]);
  let n = 1;
  while (taken.has(`${prefix}-${n}`)) n += 1;
  return `${prefix}-${n}`;
}

export function nodeLabel(node: CircuitNode): string {
  switch (node.kind) {
    case "INPUT":
      return node.label.trim() || node.name.trim() || `Input ${node.index}`;
    case "OUTPUT":
      return node.label.trim() || node.name.trim() || `Output ${node.index}`;
    case "NAND":
      return `NAND ${/^nand-(\d+)$/.exec(node.id)?.[1] ?? node.id}`;
    case "MODULE":
      return node.module.label.trim() || `Module #${node.module.circuitId}`;
  }
}

/** "NAND 2 input b", "XOR output Y", "Sensor A": how messages name a pin. */
export function describePin(node: CircuitNode, pin: PinName): string {
  const label = nodeLabel(node);
  switch (node.kind) {
    case "INPUT":
    case "OUTPUT":
      return label;
    case "NAND":
      return pin === "out" ? `${label} output` : `${label} input ${pin}`;
    case "MODULE": {
      const match = /^([io])(\d+)$/.exec(pin);
      if (match === null) return `${label} pin ${pin}`;
      const isInput = match[1] === "i";
      const names = isInput ? node.module.inputNames : node.module.outputNames;
      const name = names[Number(match[2])]?.trim() || pin;
      return `${label} ${isInput ? "input" : "output"} ${name}`;
    }
  }
}

/** A count that cannot be encoded in a REF record yields no pins; validate() reports it. */
function numberedPins(prefix: string, count: number): PinName[] {
  if (!Number.isInteger(count) || count < 0 || count > MAX_MODULE_PINS) {
    return [];
  }
  return Array.from({ length: count }, (_, i) => `${prefix}${i}`);
}
