import {
  applyCommand,
  type Circuit,
  type CircuitNode,
  type Command,
  type ModuleBinding,
  type PinRef,
  pinKey,
} from "@gatequest/logic";
import { describe, expect, it } from "vitest";
import { nodeFootprint, rectsIntersect } from "./editor-geometry";
import {
  addModuleCommand,
  addNandCommand,
  clearPinCommand,
  connectPins,
  displayOrder,
  nextWireId,
  pinLabel,
  rewireInput,
  samePin,
  sourceLabel,
  sourceOptions,
  wireInto,
} from "./editor-model";
import { circuitWireRequests, routeWires, segmentBoxes } from "./wire-path";

/** Placeholder processor from the TAP-02 vectors; local fixtures only. */
const FIXTURE_CPU = "0x00000000000000000000000000000000000000aa";

const ADDER: ModuleBinding = {
  chainId: 196,
  cpu: FIXTURE_CPU,
  circuitId: "7",
  nIn: 3,
  nOut: 2,
  label: "Adder",
  inputNames: ["a", "b", "carry"],
  outputNames: ["sum", "carry out"],
};

function nand(id: string, x: number): CircuitNode {
  return { id, kind: "NAND", position: { x, y: 0 } };
}

function missionOne(extra: CircuitNode[] = []): Circuit {
  return {
    schemaVersion: 1,
    id: "mission-1",
    name: "Loading gate",
    nodes: [
      {
        id: "gateOpen",
        kind: "OUTPUT",
        name: "gateOpen",
        label: "Gate",
        index: 0,
        position: { x: 480, y: 60 },
      },
      ...extra,
      {
        id: "sensorB",
        kind: "INPUT",
        name: "sensorB",
        label: "Sensor B",
        index: 1,
        position: { x: 0, y: 120 },
      },
      {
        id: "sensorA",
        kind: "INPUT",
        name: "sensorA",
        label: "Sensor A",
        index: 0,
        position: { x: 0, y: 0 },
      },
    ],
    wires: [],
  };
}

function apply(circuit: Circuit, ...commands: (Command | null)[]): Circuit {
  return commands.reduce<Circuit>((current, command) => {
    if (command === null) throw new Error("expected a command");
    return applyCommand(current, command);
  }, circuit);
}

function connect(circuit: Circuit, from: string, to: string): Circuit {
  const [fromNode = "", fromPin = ""] = from.split(":");
  const [toNode = "", toPin = ""] = to.split(":");
  const attempt = connectPins(
    circuit,
    { node: fromNode, pin: fromPin },
    { node: toNode, pin: toPin },
  );
  if (!attempt.ok) throw new Error(attempt.reason);
  return applyCommand(circuit, attempt.command);
}

describe("addNandCommand", () => {
  it("adds NAND 1 on a free grid slot", () => {
    // #when
    const command = addNandCommand(missionOne());

    // #then
    expect(command.node).toMatchObject({ id: "nand-1", kind: "NAND" });
    expect(command.node.position.x % 12).toBe(0);
  });

  it("numbers the next gate after the ones already placed", () => {
    // #given
    const circuit = apply(missionOne(), addNandCommand(missionOne()));

    // #then
    expect(addNandCommand(circuit).node.id).toBe("nand-2");
  });
});

describe("addModuleCommand", () => {
  it("adds the module binding as a MODULE part", () => {
    // #when
    const command = addModuleCommand(missionOne(), ADDER);

    // #then
    expect(command.node).toMatchObject({
      id: "module-1",
      kind: "MODULE",
      module: ADDER,
    });
  });

  it("keeps a new part off the wires already on the board", () => {
    // #given
    let board = missionOne([nand("nand-1", 180), nand("nand-2", 300)]);
    board = connect(board, "sensorA:out", "nand-1:a");
    board = connect(board, "sensorB:out", "nand-1:b");
    board = connect(board, "nand-1:out", "nand-2:a");
    board = connect(board, "nand-1:out", "nand-2:b");
    board = connect(board, "nand-2:out", "gateOpen:in");

    // #when
    const { node } = addModuleCommand(board, ADDER);
    const footprint = nodeFootprint(node);
    const room = {
      x: footprint.x - 24,
      y: footprint.y - 12,
      width: footprint.width + 36,
      height: footprint.height + 24,
    };
    const { paths } = routeWires(circuitWireRequests(board));
    const crossed = Object.values(paths)
      .flatMap(segmentBoxes)
      .filter((box) => rectsIntersect(box, room));

    // #then
    expect(crossed).toEqual([]);
  });
});

describe("connectPins", () => {
  const board = missionOne([nand("nand-1", 180)]);

  it("connects an output to an input with a fresh wire id", () => {
    // #when
    const attempt = connectPins(
      board,
      { node: "sensorA", pin: "out" },
      { node: "nand-1", pin: "a" },
    );

    // #then
    expect(attempt).toEqual({
      ok: true,
      from: { node: "sensorA", pin: "out" },
      to: { node: "nand-1", pin: "a" },
      command: {
        type: "connect",
        wire: {
          id: "wire-1",
          from: { node: "sensorA", pin: "out" },
          to: { node: "nand-1", pin: "a" },
        },
      },
    });
  });

  it("accepts the pins picked input first", () => {
    // #when
    const attempt = connectPins(
      board,
      { node: "nand-1", pin: "b" },
      { node: "sensorB", pin: "out" },
    );

    // #then
    expect(attempt.ok && attempt.from).toEqual({ node: "sensorB", pin: "out" });
  });

  it("passes the logic package's reason through when the input is already driven", () => {
    // #given
    const wired = connect(board, "sensorA:out", "nand-1:a");

    // #when
    const attempt = connectPins(
      wired,
      { node: "sensorB", pin: "out" },
      { node: "nand-1", pin: "a" },
    );

    // #then
    expect(attempt).toEqual({
      ok: false,
      reason: "This pin already has an input. Remove that wire first.",
    });
  });

  it("refuses two inputs", () => {
    // #when
    const attempt = connectPins(
      board,
      { node: "nand-1", pin: "a" },
      { node: "gateOpen", pin: "in" },
    );

    // #then
    expect(attempt.ok).toBe(false);
  });
});

describe("nextWireId", () => {
  it("reuses the smallest free number", () => {
    // #given
    const board = missionOne([nand("nand-1", 180)]);
    const wired = connect(
      connect(board, "sensorA:out", "nand-1:a"),
      "sensorB:out",
      "nand-1:b",
    );
    const withGap = apply(wired, { type: "disconnect", wireId: "wire-1" });

    // #then
    expect(nextWireId(withGap)).toBe("wire-1");
  });
});

describe("sourceOptions", () => {
  it("lists every output that would not loop back, in reading order", () => {
    // #given
    const board = connect(
      missionOne([nand("nand-1", 180), nand("nand-2", 300)]),
      "nand-1:out",
      "nand-2:a",
    );

    // #when
    const options = sourceOptions(board, { node: "nand-1", pin: "a" }).map(
      pinKey,
    );

    // #then
    expect(options).toEqual(["sensorA:out", "sensorB:out"]);
  });

  it("keeps the current source of a driven pin as an option", () => {
    // #given
    const board = connect(
      missionOne([nand("nand-1", 180)]),
      "sensorA:out",
      "nand-1:a",
    );

    // #when
    const options = sourceOptions(board, { node: "nand-1", pin: "a" }).map(
      pinKey,
    );

    // #then
    expect(options).toEqual(["sensorA:out", "sensorB:out"]);
  });
});

describe("rewireInput", () => {
  const board = connect(
    missionOne([nand("nand-1", 180)]),
    "sensorA:out",
    "nand-1:a",
  );

  it("replaces the current source in one undoable command", () => {
    // #when
    const command = rewireInput(
      board,
      { node: "nand-1", pin: "a" },
      { node: "sensorB", pin: "out" },
    );

    // #then
    expect(command?.type).toBe("batch");
    expect(
      apply(board, command).wires.map((wire) => pinKey(wire.from)),
    ).toEqual(["sensorB:out"]);
  });

  it("disconnects when the pin is set to not connected", () => {
    // #then
    expect(rewireInput(board, { node: "nand-1", pin: "a" }, null)).toEqual({
      type: "disconnect",
      wireId: "wire-1",
    });
  });

  it("does nothing when the source is unchanged", () => {
    // #then
    expect(
      rewireInput(
        board,
        { node: "nand-1", pin: "a" },
        { node: "sensorA", pin: "out" },
      ),
    ).toBeNull();
  });
});

describe("a pin with a wire left from a deleted part", () => {
  // validate() reports such a wire on its own and calls the pin unconnected, so canConnect() lets
  // the pin be wired; the editor has to read it the same way.
  const pin: PinRef = { node: "nand-1", pin: "a" };
  const board: Circuit = {
    ...missionOne([nand("nand-1", 180)]),
    wires: [{ id: "stale", from: { node: "ghost", pin: "out" }, to: pin }],
  };

  it("reads as not connected while that wire is its only one", () => {
    // #then
    expect(wireInto(board, pin)).toBeUndefined();
  });

  it("is read and rewired by its live wire once it is connected", () => {
    // #given the wires a canvas connect leaves: the stale one, then a live one
    const wired = connect(board, "sensorA:out", "nand-1:a");

    // #when
    const shown = wireInto(wired, pin);
    const options = sourceOptions(wired, pin).map(pinKey);
    const rewired = apply(
      wired,
      rewireInput(wired, pin, { node: "sensorB", pin: "out" }),
    );

    // #then the stale wire stays for validate() to report
    expect({
      shown: shown?.id,
      options,
      sources: rewired.wires
        .filter((wire) => samePin(wire.to, pin))
        .map((wire) => pinKey(wire.from)),
    }).toEqual({
      shown: "wire-1",
      options: ["sensorA:out", "sensorB:out"],
      sources: ["ghost:out", "sensorB:out"],
    });
  });
});

describe("clearPinCommand", () => {
  it("removes every wire on an output in one step", () => {
    // #given
    const board = missionOne([nand("nand-1", 180)]);
    const fanned = connect(
      connect(board, "sensorA:out", "nand-1:a"),
      "sensorA:out",
      "nand-1:b",
    );

    // #when
    const command = clearPinCommand(fanned, { node: "sensorA", pin: "out" });

    // #then
    expect(apply(fanned, command).wires).toEqual([]);
  });

  it("returns null for a pin without wires", () => {
    // #then
    expect(
      clearPinCommand(missionOne(), { node: "gateOpen", pin: "in" }),
    ).toBeNull();
  });
});

describe("displayOrder", () => {
  it("reads inputs by index, then parts as placed, then outputs", () => {
    // #given
    const board = missionOne([nand("nand-2", 300), nand("nand-1", 180)]);

    // #then
    expect(displayOrder(board).map((node) => node.id)).toEqual([
      "sensorA",
      "sensorB",
      "nand-2",
      "nand-1",
      "gateOpen",
    ]);
  });
});

describe("pin words", () => {
  const adder: CircuitNode = {
    id: "module-1",
    kind: "MODULE",
    module: ADDER,
    position: { x: 0, y: 0 },
  };

  it("names pins the way the logic package's messages do", () => {
    // #then
    expect([
      pinLabel(nand("nand-2", 0), "b"),
      pinLabel(nand("nand-2", 0), "out"),
      pinLabel(adder, "i2"),
      pinLabel(adder, "o1"),
    ]).toEqual([
      "NAND 2 input b",
      "NAND 2 output",
      "Adder input carry",
      "Adder output carry out",
    ]);
  });

  it("names a multi-output module's outputs in source menus", () => {
    // #then
    expect([
      sourceLabel(adder, "o0"),
      sourceLabel(nand("nand-1", 0), "out"),
    ]).toEqual(["Adder: sum", "NAND 1"]);
  });
});
