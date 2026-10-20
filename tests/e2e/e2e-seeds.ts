import { gatequestSeedsSchema } from "../../packages/content/src/gatequest-schema";
import type { GateQuestSeeds } from "../../packages/content/src/index";
import raw from "./data/gatequest-seeds.json" with { type: "json" };

/**
 * The synthetic GateQuest processor and prepublished parents that the seeded end-to-end build pins
 * in place of packages/content/src/gatequest.generated.json (`pnpm --filter @gatequest/web
 * build:e2e`), parsed with the schema pin-seeds holds real seeds to. The fake chain serves them;
 * they exist on no chain.
 */
export const E2E_SEEDS: GateQuestSeeds = gatequestSeedsSchema.parse(raw);

function pinned<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) {
    throw new Error(`tests/e2e/data/gatequest-seeds.json has no ${what}`);
  }
  return value;
}

/** The seeded build's GateQuest processor. */
export const E2E_PROCESSOR = pinned(E2E_SEEDS.processor, "processor");

/** The prepublished parent of the press mission. */
export const E2E_PRESS_PARENT = pinned(
  E2E_SEEDS.compositions.find(({ key }) => key === "press-interlock"),
  "press-interlock parent",
);

/** The prepublished parent of the half adder mission. */
export const E2E_ADDER_PARENT = pinned(
  E2E_SEEDS.compositions.find(({ key }) => key === "two-author-half-adder"),
  "two-author-half-adder parent",
);
