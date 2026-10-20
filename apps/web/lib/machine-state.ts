import type { Signal } from "@gatequest/logic";
import type { Address, Bit, ChainEvaluation } from "@gatequest/tapeout";
import { packBits } from "@gatequest/tapeout";
import { sameBits } from "./bits";

/**
 * The single typed object that drives a machine scene, its cause-and-effect strip
 * and its accessible description. Scene animation, narration and labels are all
 * derived from it, so they cannot disagree.
 */

export type LocalSource = "LOCAL_DRAFT" | "LOCAL_REF_PREVIEW";
export type ChainSource =
  | "CHAIN_REFERENCE"
  | "CHAIN_USER_PUBLISHED"
  | "CHAIN_PARENT_REF_VERIFIED";
export type SourceClass = LocalSource | ChainSource;

export type ChainRead =
  | { status: "idle" }
  | { status: "pending"; inputs: Bit[]; startedAt: number }
  | {
      status: "done";
      inputs: Bit[];
      evaluation: ChainEvaluation;
      /**
       * Milliseconds from the request to the answer in this browser, endpoints that gave
       * no answer included. Absent on reads built by hand.
       */
      elapsedMs?: number;
    }
  | {
      status: "error";
      inputs: Bit[];
      code: string;
      message: string;
      retryable: boolean;
    };

export interface ChainTarget {
  cpu: Address;
  id: bigint;
  /** What the strip calls it: "AND #1 on GateSmith". */
  label: string;
}

export interface MachinePort {
  name: string;
  label: string;
  /** An output's place value on a machine that adds its inputs: 1 for the ones digit, 2 for the twos. */
  place?: number;
}

export interface OutputPhrases {
  on: string;
  off: string;
  floating: string;
}

export interface MachineState {
  inputs: (MachinePort & { bit: Bit })[];
  outputs: (MachinePort & { phrases: OutputPhrases })[];
  local: {
    source: LocalSource;
    outputs: Signal[];
    /** What a comparison calls the local circuit. Defaults to "your draft". */
    subject?: string;
  };
  chain: { source: ChainSource; target: ChainTarget; read: ChainRead } | null;
  /** Which result moves the actuators once it is available. */
  driver: "local" | "chain";
}

export type ActuationStatus = "live" | "preview" | "mismatch" | "no-signal";

export interface Actuation {
  /** Values the actuators show. null freezes an actuator (no signal, or a mismatch). */
  outputs: Signal[];
  source: SourceClass;
  status: ActuationStatus;
}

function currentBits(state: MachineState): Bit[] {
  return state.inputs.map((input) => input.bit);
}

/** The chain read that belongs to the inputs on screen right now, if any. */
export function currentChainRead(state: MachineState): ChainRead {
  const read = state.chain?.read ?? { status: "idle" };
  if (read.status === "idle") return read;
  return sameBits(read.inputs, currentBits(state)) ? read : { status: "idle" };
}

/** Chain and local outputs disagree on a row where the local result is known. */
export function isMismatch(state: MachineState): boolean {
  const read = currentChainRead(state);
  if (read.status !== "done") return false;
  return read.evaluation.outputs.some((bit, i) => {
    const local = state.local.outputs[i];
    return local !== null && local !== undefined && local !== bit;
  });
}

export function actuation(state: MachineState): Actuation {
  const local = state.local;
  const localStatus: ActuationStatus = local.outputs.some((s) => s === null)
    ? "no-signal"
    : "live";

  if (state.driver === "local" || state.chain === null) {
    return {
      outputs: local.outputs,
      source: local.source,
      status: localStatus,
    };
  }

  const read = currentChainRead(state);
  if (read.status === "done") {
    if (isMismatch(state)) {
      return {
        outputs: local.outputs.map(() => null),
        source: state.chain.source,
        status: "mismatch",
      };
    }
    return {
      outputs: read.evaluation.outputs,
      source: state.chain.source,
      status: "live",
    };
  }
  return {
    outputs: local.outputs,
    source: local.source,
    status: localStatus === "no-signal" ? "no-signal" : "preview",
  };
}

const SOURCE_WORDS: Record<SourceClass, string> = {
  LOCAL_DRAFT: "local preview",
  LOCAL_REF_PREVIEW: "local preview from module tables",
  CHAIN_REFERENCE: "X Layer reference",
  CHAIN_USER_PUBLISHED: "your published circuit on X Layer",
  CHAIN_PARENT_REF_VERIFIED: "parent circuit on X Layer",
};

export function sourceWords(source: SourceClass): string {
  return SOURCE_WORDS[source];
}

function phrase(port: { phrases: OutputPhrases }, value: Signal): string {
  if (value === null) return port.phrases.floating;
  return value === 1 ? port.phrases.on : port.phrases.off;
}

function bitText(value: Signal): string {
  return value === null ? "?" : String(value);
}

/**
 * Output values in words. One output is its bit; several are named the way inputs are, "Sum=0 ·
 * Carry=1", since a bare "01" reads as a two-digit number in an order the machine does not use.
 */
function outputWords(state: MachineState, values: readonly Signal[]): string {
  if (state.outputs.length === 1) return bitText(values[0] ?? null);
  return state.outputs
    .map((port, i) => `${port.label}=${bitText(values[i] ?? null)}`)
    .join(" · ");
}

// A fixed locale keeps server and client output identical during hydration.
const GROUPED = new Intl.NumberFormat("en-US");

/** Block numbers read like the readouts show them: 73,513,287. */
export function formatBlock(block: bigint): string {
  return GROUPED.format(block);
}

/** Shown next to every chain value: the packed byte string the contract received. */
export function packedInputs(state: MachineState): string {
  return packBits(currentBits(state));
}

/** A floating local output cannot match anything, so it is never called the same. */
function comparisonVerdict(state: MachineState): string {
  const subject = state.local.subject ?? "your draft";
  if (isMismatch(state)) return `different from ${subject}`;
  if (state.local.outputs.some((signal) => signal === null)) {
    return `but ${subject} gives no signal to compare`;
  }
  return `the same as ${subject}`;
}

/** Network failures mean nobody answered; anything else is a read that came back refused. */
const UNANSWERED_CODES: ReadonlySet<string> = new Set([
  "RPC_TIMEOUT",
  "RPC_UNAVAILABLE",
]);

/**
 * The failure in a few words. The X Layer readout gives the full reason, so the strip
 * and the narration only say what kind of failure it was.
 */
function failureSentence(
  read: Extract<ChainRead, { status: "error" }>,
): string {
  if (UNANSWERED_CODES.has(read.code)) return "X Layer didn't answer.";
  if (read.code === "ABORTED") return "The X Layer read was cancelled.";
  return "The X Layer read failed.";
}

/**
 * The cause-and-effect sentence. Every clause comes from actuation() and the
 * current chain read, the same values that move the scene.
 */
export function narrate(state: MachineState): string {
  const cause = state.inputs
    .map((input) => `${input.label}=${input.bit}`)
    .join(" · ");
  const act = actuation(state);
  const read = currentChainRead(state);
  const effects = state.outputs
    .map((port, i) => phrase(port, act.outputs[i] ?? null))
    .join(", ");
  const outBits = outputWords(state, act.outputs);

  if (act.status === "mismatch" && read.status === "done" && state.chain) {
    const localBits = outputWords(state, state.local.outputs);
    const chainBits = outputWords(state, read.evaluation.outputs);
    return `${cause} → local result ${localBits}, ${state.chain.target.label} returned ${chainBits} at block ${formatBlock(read.evaluation.blockNumber)} → outputs disagree, machine stopped`;
  }

  if (state.chain && state.driver === "chain") {
    const target = state.chain.target.label;
    if (read.status === "done") {
      return `${cause} → ${target} returned ${outBits} at block ${formatBlock(read.evaluation.blockNumber)} → ${effects}`;
    }
    if (read.status === "pending") {
      return `Local preview: ${effects}; waiting for ${target} on X Layer (inputs ${packedInputs(state)})`;
    }
    if (read.status === "error") {
      return `Local preview: ${effects}. ${failureSentence(read)}`;
    }
  }

  const result =
    state.outputs.length === 1 ? `Circuit output ${outBits}` : outBits;
  const base = `${cause} → ${result} → ${effects} (${sourceWords(act.source)})`;
  if (!state.chain) return base;
  if (read.status === "pending") {
    return `${base}. Comparing inputs ${packedInputs(state)} with ${state.chain.target.label} on X Layer`;
  }
  if (read.status === "done") {
    return `${base}. ${state.chain.target.label} returned ${outputWords(state, read.evaluation.outputs)} at block ${formatBlock(read.evaluation.blockNumber)}, ${comparisonVerdict(state)}`;
  }
  if (read.status === "error") {
    return `${base}. ${failureSentence(read)}`;
  }
  return base;
}

/** How long a pending read may run before the live narration says it is waiting. */
export const QUIET_WAIT_MS = 1_500;

/**
 * What the scene's live region announces. A read still on its way is not announced
 * while it is quick, so a screen reader hears the settled result once instead of a
 * waiting sentence that is out of date a moment later. `quiet` holds every
 * announcement, for example while the machine steps through all its cases.
 */
export function liveNarration(
  state: MachineState,
  options: { pendingMs: number | null; quiet?: boolean },
): string {
  if (options.quiet) return "";
  const read = currentChainRead(state);
  if (read.status !== "pending") return narrate(state);
  if (state.driver === "local" && state.chain) {
    // The local result is settled; only the comparison clause is still on its way.
    return narrate({ ...state, chain: null });
  }
  return options.pendingMs !== null && options.pendingMs >= QUIET_WAIT_MS
    ? narrate(state)
    : "";
}
