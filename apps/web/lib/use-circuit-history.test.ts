import { type Circuit, createHistory, type History } from "@gatequest/logic";
import { describe, expect, it } from "vitest";
import { circuitHistoryReducer } from "./use-circuit-history";

function board(): Circuit {
  return {
    schemaVersion: 1,
    id: "mission-1",
    name: "Loading gate",
    nodes: [
      {
        id: "sensorA",
        kind: "INPUT",
        name: "sensorA",
        label: "Sensor A",
        index: 0,
        position: { x: 0, y: 0 },
      },
      { id: "nand-1", kind: "NAND", position: { x: 180, y: 0 } },
    ],
    wires: [],
  };
}

const CONNECT_A = {
  type: "connect",
  wire: {
    id: "wire-1",
    from: { node: "sensorA", pin: "out" },
    to: { node: "nand-1", pin: "a" },
  },
} as const;

function afterConnect(): History {
  return circuitHistoryReducer(createHistory(board()), {
    type: "command",
    command: CONNECT_A,
  });
}

describe("circuitHistoryReducer", () => {
  it("applies a command as a new undo step", () => {
    // #when
    const history = afterConnect();

    // #then
    expect([history.past.length, history.present.wires.length]).toEqual([1, 1]);
  });

  it("undoes and redoes the last step", () => {
    // #when
    const undone = circuitHistoryReducer(afterConnect(), { type: "undo" });
    const redone = circuitHistoryReducer(undone, { type: "redo" });

    // #then
    expect([undone.present.wires.length, redone.present.wires.length]).toEqual([
      0, 1,
    ]);
  });

  it("drops a refused command instead of throwing during render", () => {
    // #given
    const history = afterConnect();

    // #when
    const next = circuitHistoryReducer(history, {
      type: "command",
      command: { ...CONNECT_A, wire: { ...CONNECT_A.wire, id: "wire-2" } },
    });

    // #then
    expect(next).toBe(history);
  });

  it("starts over from a new circuit with no undo or redo steps", () => {
    // #when
    const reset = circuitHistoryReducer(afterConnect(), {
      type: "reset",
      circuit: board(),
    });

    // #then
    expect(reset).toEqual(createHistory(board()));
  });
});
