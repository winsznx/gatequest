import type { Circuit, Command, History } from "@gatequest/logic";
import {
  createHistory,
  LogicError,
  pushCommand,
  redo,
  undo,
} from "@gatequest/logic";
import { useReducer } from "react";

export type CircuitHistoryAction =
  | { type: "command"; command: Command }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "reset"; circuit: Circuit };

export function circuitHistoryReducer(
  history: History,
  action: CircuitHistoryAction,
): History {
  switch (action.type) {
    case "command":
      try {
        return pushCommand(history, action.command);
      } catch (error) {
        // The editor checks every edit before sending it, so a refusal means the
        // command was built against an older circuit. Dropping it keeps the
        // board as it was instead of throwing inside React's render.
        if (error instanceof LogicError) return history;
        throw error;
      }
    case "undo":
      return undo(history);
    case "redo":
      return redo(history);
    case "reset":
      return createHistory(action.circuit);
  }
}

export interface CircuitHistory {
  circuit: Circuit;
  dispatch: (command: Command) => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  /** Starts a fresh history at `circuit`, dropping undo and redo steps. */
  reset: (circuit: Circuit) => void;
}

/** The single owner of a draft circuit and its undo stack. Edits arrive as Commands. */
export function useCircuitHistory(initial: Circuit): CircuitHistory {
  const [history, send] = useReducer(
    circuitHistoryReducer,
    initial,
    createHistory,
  );
  return {
    circuit: history.present,
    dispatch: (command) => send({ type: "command", command }),
    undo: () => send({ type: "undo" }),
    redo: () => send({ type: "redo" }),
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    reset: (circuit) => send({ type: "reset", circuit }),
  };
}
