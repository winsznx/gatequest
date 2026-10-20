import type {
  Circuit,
  CircuitNode,
  Command,
  ModuleBinding,
  NodeId,
  PinDirection,
  PinName,
  PinRef,
  Signal,
  Wire,
} from "@gatequest/logic";
import {
  applyCommand,
  canConnect,
  nextNodeId,
  nodeLabel,
  pinDirection,
  pinKey,
  pinsOf,
} from "@gatequest/logic";
import { nextFreeSlot } from "./editor-geometry";
import { circuitWireRequests, routeWires, segmentBoxes } from "./wire-path";

/**
 * Editor-facing helpers over the @gatequest/logic model: lookups, the commands
 * the editor emits, and the words it uses for parts and pins. Validation and
 * evaluation stay in the logic package.
 */

export type AddNodeCommand = Extract<Command, { type: "addNode" }>;

export type ConnectAttempt =
  | { ok: true; command: Command; from: PinRef; to: PinRef }
  | { ok: false; reason: string };

export function samePin(a: PinRef, b: PinRef): boolean {
  return a.node === b.node && a.pin === b.pin;
}

export function findNode(
  circuit: Circuit,
  nodeId: NodeId,
): CircuitNode | undefined {
  return circuit.nodes.find((node) => node.id === nodeId);
}

export function pinDirectionOf(
  circuit: Circuit,
  pin: PinRef,
): PinDirection | undefined {
  const node = findNode(circuit, pin.node);
  return node ? pinDirection(node, pin.pin) : undefined;
}

/**
 * The wire that drives input pin `input`, as validate() and evaluate() see it.
 * A wire from a deleted part or a missing pin drives nothing: a pin fed only by
 * one reads as not connected, and canConnect() lets it be wired.
 */
export function wireInto(circuit: Circuit, input: PinRef): Wire | undefined {
  return circuit.wires.find(
    (wire) =>
      samePin(wire.to, input) && pinDirectionOf(circuit, wire.from) === "out",
  );
}

export function wiresAt(circuit: Circuit, pin: PinRef): Wire[] {
  return circuit.wires.filter(
    (wire) => samePin(wire.from, pin) || samePin(wire.to, pin),
  );
}

export function nextWireId(circuit: Circuit): string {
  const used = new Set(circuit.wires.map((wire) => wire.id));
  let n = 1;
  while (used.has(`wire-${n}`)) n++;
  return `wire-${n}`;
}

const KIND_RANK: Record<CircuitNode["kind"], number> = {
  INPUT: 0,
  NAND: 1,
  MODULE: 1,
  OUTPUT: 2,
};

function terminalIndex(node: CircuitNode): number {
  return node.kind === "INPUT" || node.kind === "OUTPUT" ? node.index : 0;
}

/** Signal-flow reading order: inputs by index, then parts as placed, then outputs by index. */
export function displayOrder(circuit: Circuit): CircuitNode[] {
  return circuit.nodes
    .map((node, order) => ({ node, order }))
    .sort(
      (a, b) =>
        KIND_RANK[a.node.kind] - KIND_RANK[b.node.kind] ||
        terminalIndex(a.node) - terminalIndex(b.node) ||
        a.order - b.order,
    )
    .map(({ node }) => node);
}

export function outputPins(circuit: Circuit): PinRef[] {
  return displayOrder(circuit).flatMap((node) =>
    pinsOf(node).outputs.map((pin) => ({ node: node.id, pin })),
  );
}

/** Places `node` on the first free grid slot that also keeps clear of every wire. */
export function addNodeCommand(
  circuit: Circuit,
  node: CircuitNode,
): AddNodeCommand {
  const { paths } = routeWires(circuitWireRequests(circuit));
  const wires = Object.values(paths).flatMap(segmentBoxes);
  return {
    type: "addNode",
    node: { ...node, position: nextFreeSlot(circuit, node, wires) },
  };
}

export function addNandCommand(circuit: Circuit): AddNodeCommand {
  return addNodeCommand(circuit, {
    id: nextNodeId(circuit, "NAND"),
    kind: "NAND",
    position: { x: 0, y: 0 },
  });
}

export function addModuleCommand(
  circuit: Circuit,
  module: ModuleBinding,
): AddNodeCommand {
  return addNodeCommand(circuit, {
    id: nextNodeId(circuit, "MODULE"),
    kind: "MODULE",
    module,
    position: { x: 0, y: 0 },
  });
}

/**
 * Connects two pins picked in either order. canConnect() has the final say and
 * its reason is passed through untouched, so the editor never invents one.
 */
export function connectPins(
  circuit: Circuit,
  a: PinRef,
  b: PinRef,
): ConnectAttempt {
  const reversed =
    pinDirectionOf(circuit, a) === "in" && pinDirectionOf(circuit, b) === "out";
  const from = reversed ? b : a;
  const to = reversed ? a : b;
  const check = canConnect(circuit, from, to);
  if (!check.ok) return check;
  return {
    ok: true,
    from,
    to,
    command: { type: "connect", wire: { id: nextWireId(circuit), from, to } },
  };
}

/**
 * Outputs an input pin could be driven by. A driven pin is judged as if its
 * current wire were removed, because choosing another source replaces it.
 */
export function sourceOptions(circuit: Circuit, input: PinRef): PinRef[] {
  const existing = wireInto(circuit, input);
  const base = existing
    ? applyCommand(circuit, { type: "disconnect", wireId: existing.id })
    : circuit;
  const options = outputPins(base).filter(
    (source) => canConnect(base, source, input).ok,
  );
  if (existing && !options.some((source) => samePin(source, existing.from))) {
    options.unshift(existing.from);
  }
  return options;
}

function hasRepeats(ids: readonly string[]): boolean {
  return new Set(ids).size !== ids.length;
}

function append<V>(map: Map<string, V[]>, key: string, value: V): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}

/**
 * sourceOptions for every input pin at once, keyed by pinKey. The list view needs one menu
 * per gate input, and asking canConnect for each source of each pin rebuilds the circuit
 * graph every time, which grows with the cube of the gate count. This builds the graph once
 * and applies canConnect's rules from it: an output may drive an input unless it sits on the
 * same part, or on a part the input's part already reaches (the wire would close a loop),
 * or the pin keeps another driver once its own wire is replaced. Removing the wire into a
 * part never changes what that part reaches, so one search per part serves all its pins.
 * Circuits with repeated ids are invalid drafts whose graph canConnect reads differently, so
 * they take the per-pin path.
 */
export function sourceOptionsByInput(circuit: Circuit): Map<string, PinRef[]> {
  const inputs = circuit.nodes.flatMap((node) =>
    pinsOf(node).inputs.map((pin): PinRef => ({ node: node.id, pin })),
  );
  const options = new Map<string, PinRef[]>();
  if (
    hasRepeats(circuit.nodes.map((node) => node.id)) ||
    hasRepeats(circuit.wires.map((wire) => wire.id))
  ) {
    for (const input of inputs) {
      const key = pinKey(input);
      if (!options.has(key)) options.set(key, sourceOptions(circuit, input));
    }
    return options;
  }

  const nodes = new Map(circuit.nodes.map((node) => [node.id, node]));
  const direction = (ref: PinRef): PinDirection | undefined => {
    const node = nodes.get(ref.node);
    return node ? pinDirection(node, ref.pin) : undefined;
  };
  /** Wires that carry a signal, by the input pin they drive. */
  const drivers = new Map<string, Wire[]>();
  /** The wire wireInto() picks for each input pin: the first one from an output. */
  const current = new Map<string, Wire>();
  const successors = new Map<NodeId, NodeId[]>();
  for (const wire of circuit.wires) {
    const fromOut = direction(wire.from) === "out";
    const key = pinKey(wire.to);
    if (fromOut && !current.has(key)) current.set(key, wire);
    if (!fromOut || direction(wire.to) !== "in") continue;
    append(drivers, key, wire);
    append(successors, wire.from.node, wire.to.node);
  }

  const reached = new Map<NodeId, ReadonlySet<NodeId>>();
  const reachedFrom = (start: NodeId): ReadonlySet<NodeId> => {
    const known = reached.get(start);
    if (known) return known;
    const seen = new Set<NodeId>([start]);
    const pending = [start];
    for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
      for (const next of successors.get(id) ?? []) {
        if (seen.has(next)) continue;
        seen.add(next);
        pending.push(next);
      }
    }
    reached.set(start, seen);
    return seen;
  };

  const sources = outputPins(circuit);
  for (const input of inputs) {
    const key = pinKey(input);
    const existing = current.get(key);
    const othersDriving = (drivers.get(key) ?? []).some(
      (wire) => wire.id !== existing?.id,
    );
    const open =
      direction(input) === "in" && !othersDriving
        ? sources.filter(
            (source) =>
              source.node !== input.node &&
              !reachedFrom(input.node).has(source.node),
          )
        : [];
    if (existing && !open.some((source) => samePin(source, existing.from))) {
      open.unshift(existing.from);
    }
    options.set(key, open);
  }
  return options;
}

/** Drives `input` from `source`, or leaves it unconnected for null. One undo step. */
export function rewireInput(
  circuit: Circuit,
  input: PinRef,
  source: PinRef | null,
): Command | null {
  const existing = wireInto(circuit, input);
  if (source === null) {
    return existing ? { type: "disconnect", wireId: existing.id } : null;
  }
  if (existing && samePin(existing.from, source)) return null;
  const connect: Command = {
    type: "connect",
    wire: { id: nextWireId(circuit), from: source, to: input },
  };
  return existing
    ? {
        type: "batch",
        commands: [{ type: "disconnect", wireId: existing.id }, connect],
      }
    : connect;
}

/** Removes every wire on a pin as a single undo step. */
export function clearPinCommand(circuit: Circuit, pin: PinRef): Command | null {
  const commands: Command[] = wiresAt(circuit, pin).map((wire) => ({
    type: "disconnect",
    wireId: wire.id,
  }));
  const [only] = commands;
  if (!only) return null;
  return commands.length === 1 ? only : { type: "batch", commands };
}

/** A pin's name within its own part: "a", "out", or a module's declared pin name. */
export function pinShortName(node: CircuitNode, pin: PinName): string {
  if (node.kind !== "MODULE") return pin;
  const { inputs, outputs } = pinsOf(node);
  const input = inputs.indexOf(pin);
  const name =
    input >= 0
      ? node.module.inputNames[input]
      : node.module.outputNames[outputs.indexOf(pin)];
  return name?.trim() || pin;
}

/**
 * "Sensor A", "NAND 2 input b", "NAND 2 output", "XOR output Y". Same phrasing as
 * the logic package uses for pins inside its own messages.
 */
export function pinLabel(node: CircuitNode, pin: PinName): string {
  const name = nodeLabel(node);
  if (node.kind === "INPUT" || node.kind === "OUTPUT") return name;
  const side = pinDirection(node, pin) === "out" ? "output" : "input";
  if (node.kind === "NAND" && side === "output") return `${name} output`;
  return `${name} ${side} ${pinShortName(node, pin)}`;
}

/** How an output reads in a source menu: "Sensor A", "NAND 1", "Adder: sum". */
export function sourceLabel(node: CircuitNode, pin: PinName): string {
  const name = nodeLabel(node);
  if (node.kind !== "MODULE" || pinsOf(node).outputs.length <= 1) return name;
  return `${name}: ${pinShortName(node, pin)}`;
}

export function pinRefLabel(circuit: Circuit, pin: PinRef): string {
  const node = findNode(circuit, pin.node);
  return node ? pinLabel(node, pin.pin) : pin.pin;
}

export function signalText(value: Signal | undefined): "1" | "0" | "?" {
  if (value === 1) return "1";
  if (value === 0) return "0";
  return "?";
}

export function signalWords(value: Signal | undefined): string {
  return value === 1 || value === 0 ? `value ${value}` : "no signal";
}
