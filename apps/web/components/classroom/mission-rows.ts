import { MISSIONS, type Mission, type MissionId } from "@gatequest/content";
import { indexToBits } from "@gatequest/tapeout";

export function missionById(id: MissionId): Mission | undefined {
  return MISSIONS.find((mission) => mission.id === id);
}

/** A packed input row in the mission's own sensor names: "Sensor A=1, Sensor B=0". */
export function rowLabel(mission: Mission, row: number): string {
  const inputs = mission.starter.nodes
    .flatMap((node) => (node.kind === "INPUT" ? [node] : []))
    .sort((a, b) => a.index - b.index);
  const bits = indexToBits(row, inputs.length);
  return inputs.map((input, i) => `${input.label}=${bits[i]}`).join(", ");
}

/** "Due 14 Dec 2026" in the reader's locale, for a YYYY-MM-DD date. */
export function formatDue(due: string): string {
  return new Date(`${due}T00:00:00Z`).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

export const TEXT_FIELD_CLASS =
  "mt-1.5 h-10 w-full rounded-control border border-rule bg-paper px-3 text-control text-ink transition-colors duration-150 placeholder:text-graphite hover:border-graphite/60 max-sm:h-11";
