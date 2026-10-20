import { describe, expect, it } from "vitest";
import { MACHINES, signalBoard } from "./machines";
import type { MachineDefinition } from "./types";

describe("MACHINES", () => {
  it("defines the loading gate's sensors and gate", () => {
    // #when
    const machine = MACHINES["loading-gate"];

    // #then
    expect(machine).toEqual({
      id: "loading-gate",
      title: "Loading gate",
      inputs: [
        { name: "sensorA", label: "Sensor A" },
        { name: "sensorB", label: "Sensor B" },
      ],
      outputs: [
        {
          name: "gateOpen",
          label: "Gate",
          phrases: {
            on: "gate opens",
            off: "gate stays shut",
            floating: "gate has no signal",
          },
        },
      ],
    });
  });

  it("defines the diverter's sensors and flap", () => {
    // #when
    const machine = MACHINES.diverter;

    // #then
    expect(machine).toEqual({
      id: "diverter",
      title: "Diverter",
      inputs: [
        { name: "itemLeft", label: "Sensor A" },
        { name: "itemRight", label: "Sensor B" },
      ],
      outputs: [
        {
          name: "divert",
          label: "Diverter",
          phrases: {
            on: "parcel goes right",
            off: "parcel goes straight",
            floating: "diverter has no signal",
          },
        },
      ],
    });
  });

  it("defines the press's guard, two buttons and ram", () => {
    // #when
    const machine = MACHINES.press;

    // #then
    expect(machine).toEqual({
      id: "press",
      title: "Stamping press",
      inputs: [
        { name: "guard", label: "Guard closed" },
        { name: "left", label: "Left button" },
        { name: "right", label: "Right button" },
      ],
      outputs: [
        {
          name: "fire",
          label: "Press",
          phrases: {
            on: "press stamps",
            off: "press holds",
            floating: "press has no signal",
          },
        },
      ],
    });
  });

  it("defines the adder board's two bits and its sum and carry lamps", () => {
    // #when
    const machine = MACHINES["half-adder-board"];

    // #then
    expect(machine).toEqual({
      id: "half-adder-board",
      title: "Adder board",
      inputs: [
        { name: "a", label: "A" },
        { name: "b", label: "B" },
      ],
      outputs: [
        {
          name: "sum",
          label: "Sum",
          phrases: {
            on: "sum lamp on",
            off: "sum lamp off",
            floating: "sum lamp has no signal",
          },
          place: 1,
        },
        {
          name: "carry",
          label: "Carry",
          phrases: {
            on: "carry lamp on",
            off: "carry lamp off",
            floating: "carry lamp has no signal",
          },
          place: 2,
        },
      ],
    });
  });

  it("gives the adder board a two-switch, two-lamp signal board's ports", () => {
    // #given
    const board = signalBoard(2, 2);

    // #when
    const adder = MACHINES["half-adder-board"];

    // #then
    expect([adder.inputs.length, adder.outputs.length]).toEqual([
      board.inputs.length,
      board.outputs.length,
    ]);
  });

  it("keys every machine by its own id", () => {
    // #when
    const mismatched = Object.entries(MACHINES).filter(
      ([id, machine]) => machine.id !== id,
    );

    // #then
    expect(mismatched).toEqual([]);
  });

  it("sizes its signal board for a two-input, one-output module", () => {
    // #when
    const board = MACHINES["signal-board"];

    // #then
    expect(board).toEqual(signalBoard(2, 1));
  });

  it("is frozen, so a screen cannot rename a port", () => {
    // #when
    const frozen = [
      Object.isFrozen(MACHINES),
      Object.isFrozen(MACHINES.press.inputs[0]),
      Object.isFrozen(MACHINES.press.outputs[0]?.phrases),
    ];

    // #then
    expect(frozen).toEqual([true, true, true]);
  });
});

describe("signalBoard", () => {
  it("numbers one switch per input and one lamp per output", () => {
    // #when
    const board = signalBoard(3, 2);

    // #then
    expect(board).toEqual({
      id: "signal-board",
      title: "Signal board",
      inputs: [
        { name: "input0", label: "Input 0" },
        { name: "input1", label: "Input 1" },
        { name: "input2", label: "Input 2" },
      ],
      outputs: [
        {
          name: "lamp0",
          label: "Lamp 0",
          phrases: {
            on: "lamp on",
            off: "lamp off",
            floating: "lamp has no signal",
          },
        },
        {
          name: "lamp1",
          label: "Lamp 1",
          phrases: {
            on: "lamp on",
            off: "lamp off",
            floating: "lamp has no signal",
          },
        },
      ],
    });
  });

  it("accepts a module without inputs", () => {
    // #when
    const board = signalBoard(0, 1);

    // #then
    expect([board.inputs.length, board.outputs.length]).toEqual([0, 1]);
  });

  it.each([
    ["no outputs", 2, 0],
    ["negative inputs", -1, 1],
    ["fractional inputs", 1.5, 1],
    ["more outputs than a REF can carry", 2, 256],
  ])("refuses %s", (_case, nIn, nOut) => {
    // #when
    const build = (): MachineDefinition => signalBoard(nIn, nOut);

    // #then
    expect(build).toThrow(RangeError);
  });

  it("returns a fresh board the caller may change", () => {
    // #given
    const board = signalBoard(1, 1);

    // #when
    board.inputs.push({ name: "input1", label: "Input 1" });

    // #then
    expect(signalBoard(1, 1).inputs).toHaveLength(1);
  });
});
