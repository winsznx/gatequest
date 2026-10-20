import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { rehearsalEvidencePath, writeNewFile } from "./evidence-file";

function thrown(run: () => void): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to throw");
}

describe("rehearsalEvidencePath", () => {
  it("names the file after the second the run started, so a second run that day gets a file of its own", () => {
    // #given / #when
    const path = rehearsalEvidencePath("2026-10-19T21:01:28.969Z");
    // #then
    expect(path).toBe(
      "evidence/chain/fork-rehearsal-2026-10-19T21-01-28Z.json",
    );
  });

  it("names the rehearsal the file belongs to", () => {
    // #given / #when
    const path = rehearsalEvidencePath(
      "2026-10-20T03:14:15.926Z",
      "fork-ui-rehearsal",
    );
    // #then
    expect(path).toBe(
      "evidence/chain/fork-ui-rehearsal-2026-10-20T03-14-15Z.json",
    );
  });

  it("refuses a start time that is not an ISO timestamp", () => {
    // #given / #when / #then
    expect(() => rehearsalEvidencePath("Oct 19 2026")).toThrow(RangeError);
  });
});

describe("writeNewFile", () => {
  let folder = "";

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "gatequest-evidence-"));
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  it("refuses to replace evidence that is already there", () => {
    // #given a first run's evidence
    const path = join(folder, "chain", "fork-rehearsal.json");
    writeNewFile(path, "first run\n");
    // #when a second run writes to the same path
    const error = thrown(() => writeNewFile(path, "second run\n"));
    // #then
    expect(error).toMatchObject({ code: "EEXIST" });
  });

  it("leaves the first run's evidence as it was", () => {
    // #given a first run's evidence, and a second run that tried to write over it
    const path = join(folder, "chain", "fork-rehearsal.json");
    writeNewFile(path, "first run\n");
    thrown(() => writeNewFile(path, "second run\n"));
    // #when
    const kept = readFileSync(path, "utf8");
    // #then
    expect(kept).toBe("first run\n");
  });
});
