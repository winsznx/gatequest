import type { Address } from "@gatequest/tapeout";
import type { MachineState } from "@/lib/machine-state";

/** What the DIP chip prints and announces. Identity is the chain identity (cpu, circuitId). */
export interface ModuleChipData {
  label: string;
  /** Decimal string, as in ModuleBinding.circuitId. */
  circuitId: string;
  cpu: Address;
  nIn: number;
  nOut: number;
  owner?: Address;
  cpuName?: string;
}

export type BayContents =
  | { kind: "empty" }
  /** The learner's board: loose NAND gates and the published modules wired in beside them. */
  | { kind: "draft"; nandCount: number; moduleCount: number }
  /** A circuit read from a file, such as a CircuitVerse import, before the learner edits it. */
  | { kind: "imported"; gateCount: number }
  | { kind: "module"; chip: ModuleChipData };

export interface MachineSceneProps {
  state: MachineState;
  onToggleInput: (index: number) => void;
  bay: BayContents;
  onBayActivate?: () => void;
  /** What pressing the bay does, added to its accessible name: "Press to install OR #2 on Cerebr". */
  bayActionLabel?: string;
  /**
   * Whether the scene's live region speaks. False holds announcements, for example while
   * the machine steps through every case; the settled state is announced once it is true.
   */
  announce?: boolean;
  /** "compact" folds the readouts into one line: the label of what drives the machine and its block. */
  readouts?: ReadoutsVariant;
  className?: string;
}

export type ReadoutsVariant = "full" | "compact";
