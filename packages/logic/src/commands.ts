import { LogicError } from "./errors";
import type { Circuit, CircuitNode, Command, History, NodeId } from "./types";
import { canConnect } from "./validate";

/** Undo depth. Older states are dropped first. */
export const HISTORY_LIMIT = 200;

/**
 * Applies one edit without mutating `circuit`. Refused edits throw a LogicError
 * whose message can be shown to the learner. A batch is atomic: if any command
 * is refused, nothing is applied. An edit that changes nothing returns `circuit`
 * itself, so pushCommand() can skip it.
 */
export function applyCommand(circuit: Circuit, command: Command): Circuit {
  switch (command.type) {
    case "addNode": {
      if (circuit.nodes.some((node) => node.id === command.node.id)) {
        throw new LogicError(
          "DUPLICATE_ID",
          `A part with the id "${command.node.id}" is already on the board.`,
        );
      }
      return { ...circuit, nodes: [...circuit.nodes, command.node] };
    }
    case "removeNode": {
      requireNode(circuit, command.nodeId);
      return {
        ...circuit,
        nodes: circuit.nodes.filter((node) => node.id !== command.nodeId),
        wires: circuit.wires.filter(
          (wire) =>
            wire.from.node !== command.nodeId &&
            wire.to.node !== command.nodeId,
        ),
      };
    }
    case "moveNode": {
      const node = requireNode(circuit, command.nodeId);
      const { x, y } = command.position;
      if (node.position.x === x && node.position.y === y) return circuit;
      return {
        ...circuit,
        nodes: circuit.nodes.map(
          (candidate): CircuitNode =>
            candidate.id === command.nodeId
              ? { ...candidate, position: command.position }
              : candidate,
        ),
      };
    }
    case "connect": {
      const { wire } = command;
      if (circuit.wires.some((existing) => existing.id === wire.id)) {
        throw new LogicError(
          "DUPLICATE_ID",
          `A wire with the id "${wire.id}" already exists.`,
        );
      }
      const check = canConnect(circuit, wire.from, wire.to);
      if (!check.ok) throw new LogicError("CONNECT_REFUSED", check.reason);
      return { ...circuit, wires: [...circuit.wires, wire] };
    }
    case "disconnect": {
      if (!circuit.wires.some((wire) => wire.id === command.wireId)) {
        throw new LogicError(
          "UNKNOWN_WIRE",
          `There is no wire "${command.wireId}" to remove.`,
        );
      }
      return {
        ...circuit,
        wires: circuit.wires.filter((wire) => wire.id !== command.wireId),
      };
    }
    case "batch":
      return command.commands.reduce(
        (current, next) => applyCommand(current, next),
        circuit,
      );
  }
}

export function createHistory(circuit: Circuit): History {
  return { past: [], present: circuit, future: [] };
}

/** Applies `command` as a new undo step. Throws like applyCommand(); a no-op edit leaves history unchanged. */
export function pushCommand(history: History, command: Command): History {
  const next = applyCommand(history.present, command);
  if (next === history.present) return history;
  return {
    past: [...history.past, history.present].slice(-HISTORY_LIMIT),
    present: next,
    future: [],
  };
}

export function undo(history: History): History {
  const previous = history.past.at(-1);
  if (previous === undefined) return history;
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future],
  };
}

export function redo(history: History): History {
  const [next, ...later] = history.future;
  if (next === undefined) return history;
  return {
    past: [...history.past, history.present].slice(-HISTORY_LIMIT),
    present: next,
    future: later,
  };
}

function requireNode(circuit: Circuit, id: NodeId): CircuitNode {
  const node = circuit.nodes.find((candidate) => candidate.id === id);
  if (node === undefined) {
    throw new LogicError(
      "UNKNOWN_NODE",
      `There is no part "${id}" on the board.`,
    );
  }
  return node;
}
