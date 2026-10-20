import type { MissionCheck, Signal } from "@gatequest/logic";
import type { Bit } from "@gatequest/tapeout";
import type { MachinePort } from "./machine-state";

/**
 * Hint copy for the workshop: the mission's own progressive hints, and one hint
 * generated from the learner's circuit that names the first case it gets wrong.
 */

interface Expectation {
  on: string;
  off: string;
}

/** What each mission output should do, keyed by the machine's output name. */
const EXPECTATIONS: Readonly<Record<string, Expectation>> = {
  gateOpen: { on: "the gate should open", off: "the gate should stay shut" },
  divert: {
    on: "the parcel should go right",
    off: "the parcel should go straight",
  },
  fire: { on: "the press should stamp", off: "the press should hold" },
};

/** "the gate should open"; outputs without machine words fall back to "Sum should read 1". */
export function expectationPhrase(port: MachinePort, bit: Bit): string {
  const known = EXPECTATIONS[port.name];
  if (known) return bit === 1 ? known.on : known.off;
  return `${port.label} should read ${bit}`;
}

/** "A", "A and B", "A, B and C". */
export function joinWords(parts: readonly string[]): string {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

function signalWords(value: Signal | undefined): string {
  return value === 0 || value === 1 ? String(value) : "no signal";
}

function actualClause(
  outputs: readonly MachinePort[],
  values: readonly Signal[],
): string {
  const floating = values.some((value) => value === null);
  const result =
    outputs.length <= 1
      ? signalWords(values[0])
      : joinWords(
          outputs.map((port, i) => `${port.label}=${signalWords(values[i])}`),
        );
  const gives = `your circuit gives ${result}`;
  return floating
    ? `${gives}, so something on the way to the output is not connected`
    : gives;
}

/**
 * The first case the circuit gets wrong, in the machine's words:
 * "With Sensor A=1 and Sensor B=1 the gate should open; your circuit gives 0."
 * Null when every case passes.
 */
export function failingRowHint(
  check: MissionCheck,
  inputs: readonly MachinePort[],
  outputs: readonly MachinePort[],
): string | null {
  const row = check.rows.find((candidate) => !candidate.pass);
  if (row === undefined) return null;
  const cause =
    inputs.length === 0
      ? "With no inputs"
      : `With ${joinWords(inputs.map((port, i) => `${port.label}=${row.inputs[i] ?? 0}`))}`;
  const wanted = joinWords(
    outputs.map((port, i) => expectationPhrase(port, row.expected[i] ?? 0)),
  );
  return `${cause} ${wanted}; ${actualClause(outputs, row.outputs)}.`;
}

export type NextHint = "hint" | "solution" | "none";

export interface HintProgress {
  /** Conceptual hints revealed so far, gentlest first. */
  shown: readonly string[];
  /** Conceptual hints still hidden. */
  remaining: number;
  /** The mission's last hint, which spells out the whole answer. */
  solution: string | null;
  solutionShown: boolean;
  next: NextHint;
}

/**
 * Where the learner is in the hint ladder. Every hint but the last is conceptual and
 * opens one at a time; the last is the worked solution and opens only on its own.
 */
export function hintProgress(
  hints: readonly string[],
  revealed: number,
  solutionShown: boolean,
): HintProgress {
  const solution = hints.at(-1) ?? null;
  const conceptual = hints.slice(0, -1);
  const count = Math.min(Math.max(0, Math.floor(revealed)), conceptual.length);
  const remaining = conceptual.length - count;
  const opened = solution !== null && solutionShown;
  const next: NextHint =
    remaining > 0 ? "hint" : solution !== null && !opened ? "solution" : "none";
  return {
    shown: conceptual.slice(0, count),
    remaining,
    solution,
    solutionShown: opened,
    next,
  };
}
