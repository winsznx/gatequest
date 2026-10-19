import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildGoldenVectors,
  GOLDEN_COMMAND,
  GOLDEN_PATH,
  writeGoldenVectors,
} from "./write-golden";

const WRITE = process.env.WRITE_GOLDEN === "1";

describe("evidence/compiler/golden-vectors.json", () => {
  it.runIf(WRITE)("is regenerated from the fixtures by local code", () => {
    // #when
    const vectors = writeGoldenVectors();

    // #then
    expect(JSON.parse(readFileSync(GOLDEN_PATH, "utf8"))).toEqual(vectors);
  });

  it.skipIf(WRITE)(
    "matches what the current code computes, so public claims citing it stay true",
    () => {
      // #given
      const expected = buildGoldenVectors();

      // #then
      expect(
        existsSync(GOLDEN_PATH),
        `missing ${GOLDEN_PATH}; run ${GOLDEN_COMMAND}`,
      ).toBe(true);
      expect(
        JSON.parse(readFileSync(GOLDEN_PATH, "utf8")),
        `stale golden vectors; run ${GOLDEN_COMMAND}`,
      ).toEqual(expected);
    },
  );
});
