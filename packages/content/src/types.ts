import type { Circuit } from "@gatequest/logic";
import type { Address, Bit, Hex } from "@gatequest/tapeout";

/**
 * What a module computes, classified from its chain truth table by scripts/pin-modules.mjs.
 * COMPOSED is a circuit built from REF records whose table is none of the named functions;
 * OTHER is any other unnamed table.
 */
export type CuratedModuleFunction =
  | "AND"
  | "OR"
  | "XOR"
  | "NAND"
  | "NOR"
  | "XNOR"
  | "NOT"
  | "HALF_ADDER"
  | "COMPOSED"
  | "OTHER";

/**
 * "two-input": a two-input, one-output gate, the bricks missions hand out.
 * "composed": a deployed parent whose netlist REFs other circuits.
 * "community": any other published circuit worth showing.
 */
export type CuratedModuleCategory = "two-input" | "composed" | "community";

/** Who taped the circuit out, from the TapedOut event its processor emitted. */
export interface ModuleAuthor {
  address: Address;
  tapeoutBlock: number;
  tapeoutTx: Hex;
}

/** A circuit that a module's netlist points at with a REF record. */
export interface ModuleRef {
  cpu: Address;
  /** Decimal string, as in ModuleBinding.circuitId. */
  circuitId: string;
}

/**
 * A published TapeOut circuit on X Layer with provenance pinned from live reads. Apart from key,
 * label and category, every field was read from the chain at pinnedAtBlock, or derived from such a
 * read, by scripts/pin-modules.mjs; the chain stays the source of truth. Registry entries are
 * frozen, so copy before changing anything (toModuleBinding does).
 */
export interface CuratedModule {
  key: string;
  label: string;
  function: CuratedModuleFunction;
  category: CuratedModuleCategory;
  chainId: 196;
  /** Circuits (processor) contract. */
  cpu: Address;
  /** Position of the processor in the factory's cpuAt list. */
  cpuIndex: number;
  /** The processor's name(); a string its creator chose. */
  cpuName: string;
  /** Decimal string, as in ModuleBinding.circuitId. */
  circuitId: string;
  nIn: number;
  nOut: number;
  /** Always 0 here: eval only answers for circuits without state. */
  nState: number;
  /** Flattened through REFs, as circuitInfo reports it. */
  gateCount: number;
  inputNames: string[];
  outputNames: string[];
  /** eval results: truthTable[packedInput] = output bits, LSB-first (TAP-02 §5). */
  truthTable: Bit[][];
  /** netlist(id) bytes. */
  netlist: Hex;
  /** From the circuit's TapedOut log; null when that log was not located. Never inferred from the owner. */
  author: ModuleAuthor | null;
  /** ownerOf(id). Circuits are transferable tokens, so the current owner need not be the author. */
  currentOwner: Address;
  pinnedAtBlock: number;
  /** UTC date (YYYY-MM-DD) of the pinned block. */
  pinnedOn: string;
  /** Distinct REF targets of the netlist, in the order they first appear. */
  refs: ModuleRef[];
}

/** The generated registry file: where and when it was pinned, plus the modules. */
export interface CuratedRegistry {
  format: "gatequest-curated-modules/1";
  generatedBy: string;
  statement: string;
  chainId: 196;
  /** Endpoints that answered during the pin run. */
  rpcUrls: string[];
  pinnedAtBlock: number;
  pinnedBlockHash: Hex;
  pinnedOn: string;
  /** Repo-relative path of the raw reads behind every value. */
  evidence: string;
  modules: CuratedModule[];
}

export type MachineId =
  | "loading-gate"
  | "diverter"
  | "press"
  | "signal-board"
  | "half-adder-board"
  | "beacon";

export interface MachineInput {
  name: string;
  label: string;
}

/** What the narration says about an output in each state. */
export interface OutputPhrases {
  on: string;
  off: string;
  floating: string;
}

export interface MachineOutput {
  name: string;
  label: string;
  phrases: OutputPhrases;
  /**
   * The place value of this output on a machine that adds its inputs: 1 for the ones digit, 2 for
   * the twos. The board labels the lamp with it and shows the sum in decimal.
   */
  place?: number;
}

/** A machine's ports, in circuit pin order: inputs[i] is circuit input i, outputs[j] is output j. */
export interface MachineDefinition {
  id: MachineId;
  title: string;
  inputs: MachineInput[];
  outputs: MachineOutput[];
}

export type MissionId =
  | "loading-gate"
  | "diverter"
  | "press"
  | "half-adder"
  | "beacon";

/**
 * A published LATCH circuit whose step() matches a memory mission row for row, checked live by
 * scripts/chain-spike/latch-step.mjs (evidence in `evidence`).
 */
export interface StepReference {
  cpu: Address;
  cpuIndex: number;
  cpuName: string;
  circuitId: string;
  /** Owner when it was read; the processor's creator taped it out but no TapedOut log was pinned. */
  owner: Address;
  nIn: number;
  nOut: number;
  nState: number;
  netlist: Hex;
  evidence: string;
}

/**
 * How a mission's board holds memory: its last `stateBits` inputs are the stored bits as they are
 * now, and its first `stateBits` outputs are what they become at the next beat.
 */
export interface MissionMemory {
  stateBits: number;
  /** The published circuit compared through step(). */
  reference: StepReference;
}

export interface Mission {
  id: MissionId;
  /** Position in the campaign, from 1. */
  order: number;
  title: string;
  /** One line for lists and cards. */
  summary: string;
  /** The mission statement shown in the workshop. */
  brief: string;
  machine: MachineId;
  concepts: string[];
  /** expected[packedInput] = output bits; the table checkMission() compares against. */
  expected: Bit[][];
  /** Parts the learner may add: NAND gates, and these curated modules. */
  palette: { nand: boolean; moduleKeys: string[] };
  /** The board the learner starts from: the machine's input and output terminals only. */
  starter: Circuit;
  /** Starter nodes the learner cannot move or delete. */
  lockedNodeIds: string[];
  /**
   * Progressive hints, gentlest first. Every hint but the last is conceptual; the last one is the
   * full solution, so reveal it last and label it as the solution.
   */
  hints: string[];
  solution: Circuit;
  /** A published module with the same truth table, evaluated live for comparison. */
  reference: { moduleKey: string } | null;
  /** Published modules the solution reuses through REF. */
  composition: { moduleKeys: string[] } | null;
  /**
   * The parent the GateQuest team published for this mission, if any. A key alone promises
   * nothing: show it only when SEEDED_COMPOSITIONS holds that key.
   */
  seeded: { compositionKey: SeededCompositionKey } | null;
  /** Set when the board is a circuit with memory: stored bits in, next bits out. */
  memory: MissionMemory | null;
}

/** The parents GateQuest seeds on its own processor, one per composition mission. */
export type SeededCompositionKey = "press-interlock" | "two-author-half-adder";

/**
 * GateQuest's own TapeOut processor, made once with factory.createCPU from the user's wallet.
 * Every field was read from X Layer by scripts/pin-seeds.mjs.
 */
export interface GateQuestProcessor {
  /** Circuits contract: the processor's identity and the target of every GateQuest tape-out. */
  cpu: Address;
  transistors: Address;
  /** Position of the processor in the factory's cpuAt list. */
  cpuIndex: number;
  name: string;
  symbol: string;
  /** The address that sent createCPU. */
  creator: Address;
  createdAtBlock: number;
  createTx: Hex;
  pinnedAtBlock: number;
}

/** A published module that a seeded parent REFs. */
export interface SeededCompositionRef {
  cpu: Address;
  /** Decimal string, as in ModuleBinding.circuitId. */
  circuitId: string;
  /** The curated module at (cpu, circuitId). */
  moduleKey: string;
  /** Who taped the module out, from its TapedOut log as the curated registry pins it. */
  author: Address;
}

/**
 * A parent circuit the GateQuest team taped out on the seed host (the GateQuest processor, or CPU #0
 * while there is none), read back from X Layer
 * by scripts/pin-seeds.mjs: its netlist REFs only curated modules by other authors, and every row
 * of its truth table came from eval and matched the local TAP-02 evaluator.
 */
export interface SeededComposition {
  key: SeededCompositionKey;
  missionId: MissionId;
  /** The seed host: the GateQuest processor, or CPU #0 while there is none. */
  cpu: Address;
  /** Decimal string, as in ModuleBinding.circuitId. */
  circuitId: string;
  nIn: number;
  nOut: number;
  /** netlist(id) bytes, as X Layer returns them. */
  netlist: Hex;
  /** Distinct REF targets of the netlist, in the order they first appear. */
  refs: SeededCompositionRef[];
  /** The TapedOut author: the wallet that seeded the parent. */
  author: Address;
  tapeoutBlock: number;
  tapeoutTx: Hex;
  /** eval results: truthTable[packedInput] = output bits, LSB-first (TAP-02 §5). */
  truthTable: Bit[][];
  pinnedAtBlock: number;
}

/** The generated seeds file: the GateQuest processor, once it exists, and the parents on it. */
export interface GateQuestSeeds {
  format: "gatequest-seeds/1";
  processor: GateQuestProcessor | null;
  compositions: SeededComposition[];
}
