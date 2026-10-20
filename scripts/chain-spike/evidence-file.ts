import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Where a rehearsal that started at `startedAt`, an ISO timestamp in UTC, keeps its evidence: one
 * file per run, named to the second, such as evidence/chain/fork-rehearsal-2026-10-19T21-01-28Z.json.
 * A name per day let a second run that day replace the first run's evidence. Colons are left out
 * so the name is valid on every file system. `kind` names the rehearsal: "fork-rehearsal" for the
 * publish core's, "fork-ui-rehearsal" for the one driven through the app in a browser.
 */
export function rehearsalEvidencePath(
  startedAt: string,
  kind = "fork-rehearsal",
): string {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(startedAt);
  if (match === null) {
    throw new RangeError(
      `startedAt must be an ISO timestamp such as 2026-10-19T21:01:28.969Z, got "${startedAt}"`,
    );
  }
  const [, day, hours, minutes, seconds] = match;
  return `evidence/chain/${kind}-${day}T${hours}-${minutes}-${seconds}Z.json`;
}

/**
 * Writes `text` to a new file at `path`, creating its folder. An existing file is never replaced,
 * evidence of a failed run included: the write fails with EEXIST instead.
 */
export function writeNewFile(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, { flag: "wx" });
}
