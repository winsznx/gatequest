import { describe, expect, it } from "vitest";
import {
  applyCommand,
  createHistory,
  HISTORY_LIMIT,
  pushCommand,
  redo,
  undo,
} from "./commands";
import { LogicError } from "./errors";
import { nextNodeId } from "./pins";
import { andCircuit, nandNode, wire } from "./test-circuits";
import type { Circuit, Command } from "./types";
import { validate } from "./validate";

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/** AND circuit with NAND 2 placed but not wired yet. */
function partialAnd(): Circuit {
  const draft = andCircuit();
  return {
    ...draft,
    wires: draft.wires.filter((w) => ["w1", "w2"].includes(w.id)),
  };
}

function refusal(run: () => unknown): LogicError | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof LogicError) return error;
    throw error;
  }
  return undefined;
}

describe("applyCommand", () => {
  it.each<[string, Command]>([
    ["addNode", { type: "addNode", node: nandNode("nand-3") }],
    ["removeNode", { type: "removeNode", nodeId: "nand-1" }],
    [
      "moveNode",
      { type: "moveNode", nodeId: "nand-1", position: { x: 12, y: 24 } },
    ],
    [
      "connect",
      { type: "connect", wire: wire("w3", "nand-1:out", "nand-2:a") },
    ],
    ["disconnect", { type: "disconnect", wireId: "w1" }],
    [
      "batch",
      {
        type: "batch",
        commands: [{ type: "addNode", node: nandNode("nand-3") }],
      },
    ],
  ])("never mutates the circuit it is given (%s)", (_type, command) => {
    // #given
    const draft = deepFreeze(partialAnd());

    // #when
    applyCommand(draft, command);

    // #then
    expect(draft).toEqual(partialAnd());
  });

  it("adds a node at the end of the node list", () => {
    // #when
    const next = applyCommand(partialAnd(), {
      type: "addNode",
      node: nandNode("nand-3"),
    });

    // #then
    expect(next.nodes.map((node) => node.id)).toEqual([
      "in-a",
      "in-b",
      "nand-1",
      "nand-2",
      "out",
      "nand-3",
    ]);
  });

  it("refuses a node whose id is taken", () => {
    // #when
    const error = refusal(() =>
      applyCommand(partialAnd(), { type: "addNode", node: nandNode("nand-1") }),
    );

    // #then
    expect(error?.code).toBe("DUPLICATE_ID");
  });

  it("removes a node together with every wire attached to it", () => {
    // #when
    const next = applyCommand(andCircuit(), {
      type: "removeNode",
      nodeId: "nand-1",
    });

    // #then
    expect(next.wires.map((w) => w.id)).toEqual(["w5"]);
  });

  it("refuses to remove a node that is not there", () => {
    // #when
    const error = refusal(() =>
      applyCommand(partialAnd(), { type: "removeNode", nodeId: "nand-9" }),
    );

    // #then
    expect(error?.code).toBe("UNKNOWN_NODE");
  });

  it("moves a node", () => {
    // #when
    const next = applyCommand(partialAnd(), {
      type: "moveNode",
      nodeId: "nand-2",
      position: { x: 12, y: 24 },
    });

    // #then
    expect(next.nodes.find((node) => node.id === "nand-2")?.position).toEqual({
      x: 12,
      y: 24,
    });
  });

  it("returns the same circuit when a move changes nothing", () => {
    // #given
    const draft = partialAnd();

    // #when
    const next = applyCommand(draft, {
      type: "moveNode",
      nodeId: "nand-2",
      position: { x: 240, y: 0 },
    });

    // #then
    expect(next).toBe(draft);
  });

  it("connects a valid wire", () => {
    // #when
    const next = applyCommand(partialAnd(), {
      type: "connect",
      wire: wire("w3", "nand-1:out", "nand-2:a"),
    });

    // #then
    expect(next.wires.at(-1)).toEqual(wire("w3", "nand-1:out", "nand-2:a"));
  });

  it("connects a pin whose only wire comes from a deleted part, leaving that wire for validate() to report", () => {
    // #given NAND 2 input a fed only by a stale wire, as a share link or import can carry
    const base = andCircuit();
    const draft = {
      ...base,
      wires: [
        ...base.wires.filter((w) => w.id !== "w3"),
        wire("w3", "ghost:out", "nand-2:a"),
      ],
    };

    // #when
    const next = applyCommand(draft, {
      type: "connect",
      wire: wire("w9", "nand-1:out", "nand-2:a"),
    });

    // #then the pin is driven, and the stale wire is still reported for deletion
    expect(
      validate(next).map(({ code, wireIds }) => ({ code, wireIds })),
    ).toEqual([{ code: "UNKNOWN_NODE", wireIds: ["w3"] }]);
  });

  it("keeps a stale wire dead when the next NAND is added after wiring its pin", () => {
    // #given NAND 2 input a, fed by a stale wire from a NAND 3 that is gone, then wired from NAND 1
    const base = andCircuit();
    const draft = applyCommand(
      {
        ...base,
        wires: [
          ...base.wires.filter((w) => w.id !== "w3"),
          wire("w3", "nand-3:out", "nand-2:a"),
        ],
      },
      { type: "connect", wire: wire("w9", "nand-1:out", "nand-2:a") },
    );

    // #when the editor adds a NAND under the next free id
    const next = applyCommand(draft, {
      type: "addNode",
      node: nandNode(nextNodeId(draft, "NAND")),
    });

    // #then the new NAND stays off NAND 2 input a, and the stale wire is still reported
    expect(
      validate(next)
        .filter((issue) => issue.severity === "error")
        .map(({ code, wireIds }) => ({ code, wireIds })),
    ).toEqual([{ code: "UNKNOWN_NODE", wireIds: ["w3"] }]);
  });

  it("refuses an invalid wire with the reason canConnect gives", () => {
    // #given
    const draft = applyCommand(partialAnd(), {
      type: "connect",
      wire: wire("w3", "nand-1:out", "nand-2:a"),
    });

    // #when
    const error = refusal(() =>
      applyCommand(draft, {
        type: "connect",
        wire: wire("w4", "nand-2:out", "nand-1:a"),
      }),
    );

    // #then
    expect([error?.code, error?.message]).toEqual([
      "CONNECT_REFUSED",
      "This pin already has an input. Remove that wire first.",
    ]);
  });

  it("refuses a wire that would close a loop", () => {
    // #given
    const draft = applyCommand(andCircuit(), {
      type: "disconnect",
      wireId: "w2",
    });

    // #when
    const error = refusal(() =>
      applyCommand(draft, {
        type: "connect",
        wire: wire("w6", "nand-2:out", "nand-1:b"),
      }),
    );

    // #then
    expect(error?.message).toBe(
      "That wire would loop the signal back into itself.",
    );
  });

  it("refuses a wire whose id is taken", () => {
    // #when
    const error = refusal(() =>
      applyCommand(partialAnd(), {
        type: "connect",
        wire: wire("w1", "nand-1:out", "nand-2:a"),
      }),
    );

    // #then
    expect(error?.code).toBe("DUPLICATE_ID");
  });

  it("disconnects a wire", () => {
    // #when
    const next = applyCommand(andCircuit(), {
      type: "disconnect",
      wireId: "w4",
    });

    // #then
    expect(next.wires.map((w) => w.id)).toEqual(["w1", "w2", "w3", "w5"]);
  });

  it("refuses to disconnect a wire that is not there", () => {
    // #when
    const error = refusal(() =>
      applyCommand(andCircuit(), { type: "disconnect", wireId: "w9" }),
    );

    // #then
    expect(error?.code).toBe("UNKNOWN_WIRE");
  });

  it("applies a batch in order", () => {
    // #given
    const batch: Command = {
      type: "batch",
      commands: [
        { type: "connect", wire: wire("w3", "nand-1:out", "nand-2:a") },
        { type: "connect", wire: wire("w4", "nand-1:out", "nand-2:b") },
        { type: "connect", wire: wire("w5", "nand-2:out", "out:in") },
      ],
    };

    // #when
    const next = applyCommand(partialAnd(), batch);

    // #then
    expect(next).toEqual(andCircuit());
  });

  it("applies nothing from a batch when one of its commands is refused", () => {
    // #given
    const draft = deepFreeze(partialAnd());
    const batch: Command = {
      type: "batch",
      commands: [
        { type: "addNode", node: nandNode("nand-3") },
        { type: "connect", wire: wire("w3", "nand-3:out", "nand-3:a") },
      ],
    };

    // #when
    const error = refusal(() => applyCommand(draft, batch));

    // #then
    expect([error?.code, draft.nodes.length]).toEqual(["CONNECT_REFUSED", 5]);
  });
});

describe("history", () => {
  const connectW3: Command = {
    type: "connect",
    wire: wire("w3", "nand-1:out", "nand-2:a"),
  };
  const connectW4: Command = {
    type: "connect",
    wire: wire("w4", "nand-1:out", "nand-2:b"),
  };

  it("starts with nothing to undo or redo", () => {
    // #given
    const draft = partialAnd();

    // #when
    const history = createHistory(draft);

    // #then
    expect(history).toEqual({ past: [], present: draft, future: [] });
  });

  it("records the previous circuit when a command is pushed", () => {
    // #given
    const start = createHistory(partialAnd());

    // #when
    const history = pushCommand(start, connectW3);

    // #then
    expect(history.past).toEqual([start.present]);
  });

  it("restores the identical circuit on undo", () => {
    // #given
    const start = createHistory(partialAnd());
    const edited = pushCommand(pushCommand(start, connectW3), connectW4);

    // #when
    const history = undo(undo(edited));

    // #then
    expect(history.present).toBe(start.present);
  });

  it("restores the identical circuit on redo", () => {
    // #given
    const edited = pushCommand(
      pushCommand(createHistory(partialAnd()), connectW3),
      connectW4,
    );

    // #when
    const history = redo(redo(undo(undo(edited))));

    // #then
    expect(history.present).toBe(edited.present);
  });

  it("clears the redo stack when a new command is pushed", () => {
    // #given
    const undone = undo(pushCommand(createHistory(partialAnd()), connectW3));

    // #when
    const history = pushCommand(undone, connectW4);

    // #then
    expect(history.future).toEqual([]);
  });

  it.each([
    ["undo", undo],
    ["redo", redo],
  ])("does nothing on %s when there is nothing to move", (_name, step) => {
    // #given
    const history = createHistory(partialAnd());

    // #when
    const next = step(history);

    // #then
    expect(next).toBe(history);
  });

  it("does not record a command that changes nothing", () => {
    // #given
    const history = createHistory(partialAnd());

    // #when
    const next = pushCommand(history, {
      type: "moveNode",
      nodeId: "nand-2",
      position: { x: 240, y: 0 },
    });

    // #then
    expect(next).toBe(history);
  });

  it(`keeps at most ${HISTORY_LIMIT} undo steps`, () => {
    // #given
    let history = createHistory(partialAnd());

    // #when
    for (let step = 1; step <= HISTORY_LIMIT + 5; step += 1) {
      history = pushCommand(history, {
        type: "moveNode",
        nodeId: "nand-2",
        position: { x: step, y: step },
      });
    }

    // #then
    expect(history.past).toHaveLength(HISTORY_LIMIT);
  });
});
