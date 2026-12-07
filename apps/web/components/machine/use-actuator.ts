import type { Signal } from "@gatequest/logic";
import type { Bit } from "@gatequest/tapeout";
import { useState } from "react";
import {
  type ActuationStatus,
  actuation,
  type MachineState,
} from "@/lib/machine-state";

export interface ActuatorView {
  /** Where the actuator sits: the live value, or the last known one while it is frozen. */
  position: Bit;
  /** The value actuation() reports for this output. null freezes the actuator. */
  signal: Signal;
  frozen: boolean;
  status: ActuationStatus;
}

export interface ActuatorWords {
  on: string;
  off: string;
  frozen: string;
}

/** Reads one actuator from actuation(state) and holds its last position while frozen. */
export function useActuator(state: MachineState, index = 0): ActuatorView {
  const { outputs, status } = actuation(state);
  const signal = outputs[index] ?? null;
  const [held, setHeld] = useState<Bit>(signal ?? 0);
  if (signal !== null && signal !== held) setHeld(signal);
  return { position: signal ?? held, signal, frozen: signal === null, status };
}

export function actuatorTitle(
  view: ActuatorView,
  words: ActuatorWords,
): string {
  if (view.frozen) return words.frozen;
  return view.position === 1 ? words.on : words.off;
}

/** The reason shown under the title, if the actuator is not simply live. */
export function actuatorNote(view: ActuatorView): string | null {
  if (view.status === "mismatch") return "results differ";
  if (view.frozen) return "needs wiring";
  if (view.status === "preview") return "preview";
  return null;
}
