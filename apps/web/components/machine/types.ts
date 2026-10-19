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
  | { kind: "draft"; gateCount: number }
  | { kind: "module"; chip: ModuleChipData };

export interface MachineSceneProps {
  state: MachineState;
  onToggleInput: (index: number) => void;
  bay: BayContents;
  onBayActivate?: () => void;
  className?: string;
}
