import { readFileSync } from "node:fs";
import type { JsonValue } from "../json";
import { parseCvFile } from "../legacy";
import type { CvProject } from "../report";

/** Test-only access to the files in this folder. */
export function fixtureText(name: string): string {
  return readFileSync(new URL(name, import.meta.url), "utf8");
}

export function fixtureBytes(name: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(name, import.meta.url)));
}

export function fixtureJson(name: string): JsonValue {
  return JSON.parse(fixtureText(name));
}

export function legacyFixture(name: string): CvProject {
  const parsed = parseCvFile(fixtureText(name));
  if (!parsed.ok) {
    throw new Error(`${name} did not parse: ${parsed.message}`);
  }
  return parsed.project;
}

/** Scope ids of the CircuitVerse fixtures, from their own JSON. */
export const GATES_SCOPE = "11597572508";
export const HALF_ADDER_SCOPE = "98622262167";
export const FULL_ADDER_SCOPE = "69980799589";
export const SEQUENTIAL_SCOPE = "81140742990";
export const MISC_SCOPE = "60033074305";
/** Scope "7400" of cv-frontend-vue's lights.json Editor's Pick. */
export const LIGHTS_7400_SCOPE = "42876822287";
