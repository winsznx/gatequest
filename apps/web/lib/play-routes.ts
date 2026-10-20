import { MISSIONS, type Mission } from "@gatequest/content";

/** The workshop for circuits brought in from the importer. */
export const FREE_PLAY = "free";

/**
 * Where the proxy sends /play/<id> for an id that names no workshop: the static route
 * app/play/no-such-mission, whose 404 the build renders once. No stray id renders, streams
 * a 200 shell or writes a page of its own to the server's cache.
 */
export const UNKNOWN_WORKSHOP = "no-such-mission";

export function missionFor(id: string): Mission | undefined {
  return MISSIONS.find((mission) => mission.id === id);
}

/** Whether /play/<id> opens a workshop: a mission, or free play. */
export function isWorkshopId(id: string): boolean {
  return id === FREE_PLAY || missionFor(id) !== undefined;
}
