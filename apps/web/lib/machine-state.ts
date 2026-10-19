import type { Signal } from "@gatequest/logic";
import type { Address, Bit, ChainEvaluation } from "@gatequest/tapeout";
import { packBits } from "@gatequest/tapeout";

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
  | { status: "done"; inputs: Bit[]; evaluation: ChainEvaluation }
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
  /** What the strip calls it: "published AND module", "parent circuit #7". */
  label: string;
}

export interface MachinePort {
  name: string;
  label: string;
}

export interface OutputPhrases {
  on: string;
  off: string;
  floating: string;
}

export interface MachineState {
  inputs: (MachinePort & { bit: Bit })[];
  outputs: (MachinePort & { phrases: OutputPhrases })[];
  local: { source: LocalSource; outputs: Signal[] };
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

function sameBits(a: readonly Bit[], b: readonly Bit[]): boolean {
  return a.length === b.length && a.every((bit, i) => bit === b[i]);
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
  LOCAL_REF_PREVIEW: "local preview of the composition",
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

/** Shown next to every chain value: the packed byte string the contract received. */
export function packedInputs(state: MachineState): string {
  return packBits(currentBits(state));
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
  const outBits = act.outputs.map(bitText).join("");

  if (act.status === "mismatch" && read.status === "done" && state.chain) {
    const localBits = state.local.outputs.map(bitText).join("");
    const chainBits = read.evaluation.outputs.join("");
    return `${cause} → local result ${localBits}, ${state.chain.target.label} returned ${chainBits} at block ${read.evaluation.blockNumber} → outputs disagree, machine stopped`;
  }

  if (state.chain && state.driver === "chain") {
    const target = state.chain.target.label;
    if (read.status === "done") {
      return `${cause} → ${target} returned ${outBits} at block ${read.evaluation.blockNumber} → ${effects}`;
    }
    if (read.status === "pending") {
      return `Local preview: ${effects}; waiting for ${target} on X Layer (inputs ${packedInputs(state)})`;
    }
    if (read.status === "error") {
      return `Local preview: ${effects}. X Layer result unavailable: ${read.message}`;
    }
  }

  const base = `${cause} → Circuit output ${outBits} → ${effects} (${sourceWords(act.source)})`;
  if (!state.chain) return base;
  if (read.status === "pending") {
    return `${base}. Comparing inputs ${packedInputs(state)} with ${state.chain.target.label} on X Layer`;
  }
  if (read.status === "done") {
    const verdict = isMismatch(state)
      ? "different from your circuit"
      : "matching";
    return `${base}. ${state.chain.target.label} returned ${read.evaluation.outputs.join("")} at block ${read.evaluation.blockNumber}, ${verdict}`;
  }
  if (read.status === "error") {
    return `${base}. X Layer comparison unavailable: ${read.message}`;
  }
  return base;
}
