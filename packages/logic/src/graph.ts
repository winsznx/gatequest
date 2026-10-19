import { pinKey, pinsOf } from "./pins";
import type {
  Circuit,
  CircuitNode,
  NodeId,
  PinName,
  PinRef,
  Wire,
} from "./types";

export interface NodePins {
  inputs: PinName[];
  outputs: PinName[];
}

export type WireFault = "unknown-node" | "unknown-pin" | "direction";

/**
 * Indexed view of a circuit shared by validation, evaluation and compilation.
 * Only wires that join existing pins from an output to an input carry signals;
 * the rest are kept in `faults` for validate() to report.
 */
export interface CircuitGraph {
  /** The first node for each id, in circuit order. Later duplicates are a validation error. */
  readonly nodes: readonly CircuitNode[];
  readonly byId: ReadonlyMap<NodeId, CircuitNode>;
  readonly pins: ReadonlyMap<NodeId, NodePins>;
  readonly wires: readonly Wire[];
  readonly faults: readonly { wire: Wire; fault: WireFault }[];
  /** Wires into each input pin, keyed by pinKey(). */
  readonly drivers: ReadonlyMap<string, readonly Wire[]>;
  /** Wires out of each output pin, keyed by pinKey(). */
  readonly consumers: ReadonlyMap<string, readonly Wire[]>;
  /** Distinct downstream nodes of each node; a self-loop lists the node itself. */
  readonly successors: ReadonlyMap<NodeId, readonly NodeId[]>;
}

export function buildGraph(circuit: Circuit): CircuitGraph {
  const byId = new Map<NodeId, CircuitNode>();
  const pins = new Map<NodeId, NodePins>();
  for (const node of circuit.nodes) {
    if (byId.has(node.id)) continue;
    byId.set(node.id, node);
    pins.set(node.id, pinsOf(node));
  }

  const wires: Wire[] = [];
  const faults: { wire: Wire; fault: WireFault }[] = [];
  const drivers = new Map<string, Wire[]>();
  const consumers = new Map<string, Wire[]>();
  const successors = new Map<NodeId, NodeId[]>();
  for (const wire of circuit.wires) {
    const fault = wireFault(pins, wire);
    if (fault !== undefined) {
      faults.push({ wire, fault });
      continue;
    }
    wires.push(wire);
    append(drivers, pinKey(wire.to), wire);
    append(consumers, pinKey(wire.from), wire);
    const next = successors.get(wire.from.node) ?? [];
    if (!next.includes(wire.to.node)) next.push(wire.to.node);
    successors.set(wire.from.node, next);
  }

  return {
    nodes: [...byId.values()],
    byId,
    pins,
    wires,
    faults,
    drivers,
    consumers,
    successors,
  };
}

export function driversOf(graph: CircuitGraph, ref: PinRef): readonly Wire[] {
  return graph.drivers.get(pinKey(ref)) ?? [];
}

export function consumersOf(graph: CircuitGraph, ref: PinRef): readonly Wire[] {
  return graph.consumers.get(pinKey(ref)) ?? [];
}

/** The pin feeding `ref`, or undefined when it has no wire or more than one. */
export function soleDriver(
  graph: CircuitGraph,
  ref: PinRef,
): PinRef | undefined {
  const wires = driversOf(graph, ref);
  return wires.length === 1 ? wires[0]?.from : undefined;
}

export function hasSelfLoop(graph: CircuitGraph, id: NodeId): boolean {
  return graph.successors.get(id)?.includes(id) ?? false;
}

/** Every node whose value can reach an OUTPUT node. */
export function fanInCone(graph: CircuitGraph): Set<NodeId> {
  const cone = new Set<NodeId>();
  const pending = graph.nodes
    .filter((node) => node.kind === "OUTPUT")
    .map((node) => node.id);
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    for (const pin of graph.pins.get(id)?.inputs ?? []) {
      for (const wire of driversOf(graph, { node: id, pin })) {
        if (cone.has(wire.from.node)) continue;
        cone.add(wire.from.node);
        pending.push(wire.from.node);
      }
    }
  }
  return cone;
}

/** Whether a signal leaving `from` can arrive at `to` along existing wires. */
export function reaches(
  graph: CircuitGraph,
  from: NodeId,
  to: NodeId,
): boolean {
  const seen = new Set<NodeId>([from]);
  const pending = [from];
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    if (id === to) return true;
    for (const next of graph.successors.get(id) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      pending.push(next);
    }
  }
  return false;
}

interface Visit {
  index: number;
  low: number;
  onStack: boolean;
}

/**
 * Tarjan's algorithm, written iteratively so an imported circuit with a long
 * gate chain cannot overflow the call stack. Components come out downstream
 * first, so reversing the result gives a topological order of components.
 */
export function stronglyConnected(graph: CircuitGraph): NodeId[][] {
  const visits = new Map<NodeId, Visit>();
  const stack: NodeId[] = [];
  const components: NodeId[][] = [];
  let counter = 0;

  const start = (id: NodeId): Visit => {
    const visit = { index: counter, low: counter, onStack: true };
    counter += 1;
    visits.set(id, visit);
    stack.push(id);
    return visit;
  };

  for (const root of graph.nodes) {
    if (visits.has(root.id)) continue;
    const frames = [{ id: root.id, visit: start(root.id), next: 0 }];
    for (
      let frame = frames.at(-1);
      frame !== undefined;
      frame = frames.at(-1)
    ) {
      const successor = graph.successors.get(frame.id)?.[frame.next];
      if (successor !== undefined) {
        frame.next += 1;
        const seen = visits.get(successor);
        if (seen === undefined) {
          frames.push({ id: successor, visit: start(successor), next: 0 });
        } else if (seen.onStack) {
          frame.visit.low = Math.min(frame.visit.low, seen.index);
        }
        continue;
      }

      frames.pop();
      const parent = frames.at(-1);
      if (parent !== undefined) {
        parent.visit.low = Math.min(parent.visit.low, frame.visit.low);
      }
      if (frame.visit.low !== frame.visit.index) continue;

      const component: NodeId[] = [];
      for (
        let member = stack.pop();
        member !== undefined;
        member = stack.pop()
      ) {
        const visit = visits.get(member);
        if (visit !== undefined) visit.onStack = false;
        component.push(member);
        if (member === frame.id) break;
      }
      components.push(component);
    }
  }
  return components;
}

function wireFault(
  pins: ReadonlyMap<NodeId, NodePins>,
  wire: Wire,
): WireFault | undefined {
  const from = pins.get(wire.from.node);
  const to = pins.get(wire.to.node);
  if (from === undefined || to === undefined) return "unknown-node";
  if (!hasPin(from, wire.from.pin) || !hasPin(to, wire.to.pin)) {
    return "unknown-pin";
  }
  if (
    !from.outputs.includes(wire.from.pin) ||
    !to.inputs.includes(wire.to.pin)
  ) {
    return "direction";
  }
  return undefined;
}

function hasPin(pins: NodePins, pin: PinName): boolean {
  return pins.inputs.includes(pin) || pins.outputs.includes(pin);
}

function append<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}
