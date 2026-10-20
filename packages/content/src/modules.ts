import type { ModuleBinding } from "@gatequest/logic";
import {
  type CircuitRef,
  decodeNetlist,
  type ResolvedCircuit,
} from "@gatequest/tapeout";
import { chainKey } from "./chain-key";
import { deepFreeze } from "./freeze";
import { hexToBytes } from "./hex";
import generated from "./modules.generated.json" with { type: "json" };
import type { CuratedModule, CuratedRegistry } from "./types";

/**
 * The pinned registry. It is not parsed when it loads, which keeps zod out of the app's bundle:
 * pin-modules.mjs checks a registry with curatedRegistrySchema before writing it, and
 * modules.test.ts holds the committed file to the same schema. Frozen.
 */
export const CURATED_REGISTRY: CuratedRegistry = deepFreeze(
  generated as CuratedRegistry,
);

export const CURATED_MODULES: readonly CuratedModule[] =
  CURATED_REGISTRY.modules;

const byKey = new Map(CURATED_MODULES.map((module) => [module.key, module]));
const byChainKey = new Map(
  CURATED_MODULES.map((module) => [
    chainKey(module.cpu, module.circuitId),
    module,
  ]),
);
const resolvedCache = new Map<string, ResolvedCircuit>();

/** The curated module with this key. Keys are fixed at build time, so an unknown key throws. */
export function getModule(key: string): CuratedModule {
  const module = byKey.get(key);
  if (module === undefined) {
    throw new RangeError(
      `There is no curated module "${key}". Known keys: ${[...byKey.keys()].join(", ")}.`,
    );
  }
  return module;
}

/** A logic ModuleBinding for the editor, with its own copies of the names and truth table. */
export function toModuleBinding(module: CuratedModule): ModuleBinding {
  return {
    chainId: module.chainId,
    cpu: module.cpu,
    circuitId: module.circuitId,
    nIn: module.nIn,
    nOut: module.nOut,
    label: module.label,
    inputNames: [...module.inputNames],
    outputNames: [...module.outputNames],
    truthTable: module.truthTable.map((row) => [...row]),
  };
}

/**
 * A tapeout CircuitResolver over the pinned netlists: resolves a REF target when it is a curated
 * module, so drafts and REF parents can be checked and evaluated without a chain read.
 */
export function resolveCuratedCircuit(
  ref: CircuitRef,
): ResolvedCircuit | undefined {
  const key = chainKey(ref.cpu, ref.id.toString());
  const cached = resolvedCache.get(key);
  if (cached !== undefined) return cached;
  const module = byChainKey.get(key);
  if (module === undefined) return undefined;
  const circuit = deepFreeze({
    nIn: module.nIn,
    nOut: module.nOut,
    nState: module.nState,
    elements: decodeNetlist(hexToBytes(module.netlist), module.nIn),
  });
  resolvedCache.set(key, circuit);
  return circuit;
}
