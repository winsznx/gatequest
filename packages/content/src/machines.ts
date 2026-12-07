import { MAX_MODULE_PINS } from "@gatequest/logic";
import { deepFreeze } from "./freeze";
import type { MachineDefinition, MachineId, OutputPhrases } from "./types";

const LAMP_PHRASES: Readonly<OutputPhrases> = {
  on: "lamp on",
  off: "lamp off",
  floating: "lamp has no signal",
};

/**
 * The generic machine for any module: one switch per input and one lamp per output. Throws
 * RangeError for pin counts a REF record cannot carry.
 */
export function signalBoard(nIn: number, nOut: number): MachineDefinition {
  assertPinCount("nIn", nIn, 0);
  assertPinCount("nOut", nOut, 1);
  return {
    id: "signal-board",
    title: "Signal board",
    inputs: Array.from({ length: nIn }, (_, i) => ({
      name: `input${i}`,
      label: `Input ${i}`,
    })),
    outputs: Array.from({ length: nOut }, (_, i) => ({
      name: `lamp${i}`,
      label: `Lamp ${i}`,
      phrases: { ...LAMP_PHRASES },
    })),
  };
}

function assertPinCount(name: string, count: number, min: number): void {
  if (!Number.isInteger(count) || count < min || count > MAX_MODULE_PINS) {
    throw new RangeError(
      `${name} must be an integer from ${min} to ${MAX_MODULE_PINS}, got ${count}`,
    );
  }
}

/** Every machine by id. The signal board here has the two-input, one-output shape most modules have. */
export const MACHINES: Readonly<Record<MachineId, MachineDefinition>> =
  deepFreeze({
    "loading-gate": {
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
    },
    diverter: {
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
    },
    press: {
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
    },
    // The stored bit is the last input: the beacon as it is now. The output is what it becomes.
    beacon: {
      id: "beacon",
      title: "Alarm beacon",
      inputs: [
        { name: "alarm", label: "Alarm" },
        { name: "keep", label: "Keep lit" },
        { name: "stored", label: "Beacon now" },
      ],
      outputs: [
        {
          name: "next",
          label: "Next beat",
          phrases: {
            on: "beacon lit next beat",
            off: "beacon dark next beat",
            floating: "next beat has no signal",
          },
        },
      ],
    },
    "signal-board": signalBoard(2, 1),
    // The signal board's two switches and two lamps, named for a half adder's ports.
    "half-adder-board": {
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
    },
  });
