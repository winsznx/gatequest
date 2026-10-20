import type { CuratedModule } from "@gatequest/content";
import type { Address, Bit, CircuitInfo } from "@gatequest/tapeout";
import { sentenceCase, shortAddress } from "@/components/machine/format";
import type { ModuleChipData } from "@/components/machine/types";
import { curatedMachineModule, type MachineModule } from "@/lib/module-machine";

/** The tray holds these curated modules, in this order. */
export const TRAY_KEYS = [
  "and-gatesmith-1",
  "or-cerebr-2",
  "xor-tapeout-1",
] as const;

/** Tray id of the circuit a ?cpu=&id= link names. */
export const LINKED_ID = "linked";

/** Where a module's provenance comes from. */
export type ModuleOrigin =
  | { kind: "curated"; module: CuratedModule }
  | { kind: "linked"; info: CircuitInfo; owner: Address };

/** A module on the bench: what the machine runs, what the chip prints and who to credit. */
export interface BenchModule {
  /** Identity in the tray and in the bay's cycle. */
  id: string;
  module: MachineModule;
  chip: ModuleChipData;
  /** The processor's own name, when GateQuest has it. */
  processorName: string | null;
  origin: ModuleOrigin;
}

/** Tray id of a curated module. */
export function curatedId(key: string): string {
  return `curated:${key}`;
}

export function curatedBenchModule(module: CuratedModule): BenchModule {
  return {
    id: curatedId(module.key),
    module: curatedMachineModule(module),
    chip: {
      label: module.label,
      circuitId: module.circuitId,
      cpu: module.cpu,
      nIn: module.nIn,
      nOut: module.nOut,
      owner: module.currentOwner,
      cpuName: module.cpuName,
    },
    processorName: module.cpuName,
    origin: { kind: "curated", module },
  };
}

/** "unverified circuit #7 on 0x1111…1111", lower case to sit inside a sentence. */
export function linkedCircuitName(target: {
  cpu: Address;
  circuitId: string;
}): string {
  return `unverified circuit #${target.circuitId} on ${shortAddress(target.cpu)}`;
}

/**
 * The linked circuit, once this browser has worked out its truth table from the netlist
 * X Layer returned. That table is the local preview; X Layer's eval answers stay apart, as
 * the chain side, so the two can be compared rather than one standing in for the other.
 */
export function linkedBenchModule(
  target: { cpu: Address; circuitId: string },
  info: CircuitInfo,
  owner: Address,
  truthTable: readonly (readonly Bit[])[],
): BenchModule {
  return {
    id: LINKED_ID,
    module: {
      cpu: target.cpu,
      circuitId: target.circuitId,
      nIn: info.nIn,
      nOut: info.nOut,
      truthTable,
      label: linkedCircuitName(target),
    },
    chip: {
      label: "Unverified",
      circuitId: target.circuitId,
      cpu: target.cpu,
      nIn: info.nIn,
      nOut: info.nOut,
      owner,
    },
    processorName: null,
    origin: { kind: "linked", info, owner },
  };
}

/** The module's name as a heading: "AND #1 on GateSmith". */
export function moduleTitle(entry: BenchModule): string {
  return sentenceCase(entry.module.label);
}
