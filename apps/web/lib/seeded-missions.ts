import { MISSIONS, SEEDED_COMPOSITIONS } from "@gatequest/content";
import type { Address } from "@gatequest/tapeout";

/** A mission whose parent circuit the GateQuest team prepublished on X Layer. */
export interface SeededMission {
  missionId: string;
  title: string;
  circuitId: string;
  cpu: Address;
  /** The wallet that taped the parent out. */
  author: Address;
}

/** Missions with a prepublished parent, in campaign order. Empty until a seed is pinned. */
export const SEEDED_MISSIONS: readonly SeededMission[] = MISSIONS.flatMap(
  (mission) => {
    const seed = SEEDED_COMPOSITIONS.find(
      (composition) => composition.missionId === mission.id,
    );
    return seed
      ? [
          {
            missionId: mission.id,
            title: mission.title,
            circuitId: seed.circuitId,
            cpu: seed.cpu,
            author: seed.author,
          },
        ]
      : [];
  },
);
