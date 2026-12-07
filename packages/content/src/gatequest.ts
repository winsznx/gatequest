import type { Address } from "@gatequest/tapeout";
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

/**
 * X Layer CPU #0, "OnlyTestXLayer", the TapeOut team's own processor. GateQuest's seeds and learner
 * publishes go here while there is no GateQuest processor: since TapeOut's factory upgrade (found
 * 2026-12-07, implementation 0x336e9f0f4c3fee7c8c803377e4dea00293f4ae2a) createCPU pulls its
 * deployFee of 0.1 BEM (the ERC-20 at 0x60e62efa9405d6873c5deabd4e6cc91c25363952) with
 * transferFrom instead of taking OKB, and the hackathon FAQ says a project need not deploy its own
 * processor. A REF-only parent burns no transistors, so CPU #0's sold-out supply does not matter.
 */
export const FALLBACK_SEED_HOST = Object.freeze({
  cpu: "0x839bdD6fa7A66416A609A735e11DE5411B98574e",
  name: "OnlyTestXLayer",
} as const satisfies { cpu: Address; name: string });

/** The processor GateQuest's seeded parents and learner publishes are taped out on. */
export interface SeedHost {
  cpu: Address;
  name: string;
  /** "gatequest" for the pinned GateQuest processor, "fallback" for CPU #0. */
  kind: "gatequest" | "fallback";
}

/** The pinned GateQuest processor when there is one, otherwise CPU #0. */
export const SEED_HOST: SeedHost = Object.freeze(
  GATEQUEST_PROCESSOR === null
    ? { ...FALLBACK_SEED_HOST, kind: "fallback" as const }
    : {
        cpu: GATEQUEST_PROCESSOR.cpu,
        name: GATEQUEST_PROCESSOR.name,
        kind: "gatequest" as const,
      },
);

/** Parents the GateQuest team taped out on SEED_HOST and read back. */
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
