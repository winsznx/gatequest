import { deepFreeze } from "./freeze";
import generated from "./gatequest.generated.json" with { type: "json" };
import type {
  GateQuestProcessor,
  GateQuestSeeds,
  SeededComposition,
  SeededCompositionKey,
} from "./types";

/**
 * The name and symbol the user chose for the GateQuest processor (2026-10-19). pin-seeds.mjs pins
 * only a processor that createCPU made with exactly these, and gatequestSeedsSchema holds the
 * generated file to them.
 */
export const GATEQUEST_PROCESSOR_NAME = "GateQuest";
export const GATEQUEST_PROCESSOR_SYMBOL = "GQ";

/**
 * The pinned seeds. They are not parsed when they load, which keeps zod out of the app's bundle:
 * pin-seeds.mjs checks the whole file with gatequestSeedsSchema before writing it, and
 * gatequest.test.ts holds the committed file to the same schema. Frozen.
 */
const SEEDS: GateQuestSeeds = deepFreeze(generated as GateQuestSeeds);

/** GateQuest's own processor on X Layer; null until it has been created and pinned. */
export const GATEQUEST_PROCESSOR: GateQuestProcessor | null = SEEDS.processor;

/** Parents the GateQuest team taped out on GATEQUEST_PROCESSOR and read back. */
export const SEEDED_COMPOSITIONS: readonly SeededComposition[] =
  SEEDS.compositions;

/** The seeded parent with this key, or null while it has not been published and pinned. */
export function findSeededComposition(
  key: SeededCompositionKey,
): SeededComposition | null {
  return (
    SEEDED_COMPOSITIONS.find((composition) => composition.key === key) ?? null
  );
}
