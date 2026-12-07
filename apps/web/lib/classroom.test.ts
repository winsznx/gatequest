import { describe, expect, it } from "vitest";
import {
  type Assignment,
  addProgressCode,
  assignmentPath,
  checksum,
  classCsv,
  decodeProgress,
  encodeProgress,
  isClassCode,
  MAX_FAILED_RUNS,
  newClassCode,
  type ProgressReport,
  parseAssignmentQuery,
  parseTeacherClass,
  recordRun,
  summarizeClass,
  type TeacherClass,
} from "./classroom";

const ASSIGNMENT: Assignment = {
  code: "K7MQ2X",
  name: "Logic lab, period 3",
  missions: ["loading-gate", "diverter"],
  due: "2026-12-14",
};

function teacherClass(): TeacherClass {
  return { ...ASSIGNMENT, createdAt: "2026-12-07T10:00:00.000Z", students: {} };
}

function report(overrides: Partial<ProgressReport> = {}): ProgressReport {
  return {
    classCode: "K7MQ2X",
    pseudonym: "Otter",
    issuedAt: "2026-12-07T12:00:00.000Z",
    missions: {
      "loading-gate": { runs: 3, completed: true, failedRows: [1, 3] },
      diverter: { runs: 1, completed: false, failedRows: [3] },
    },
    ...overrides,
  };
}

describe("class codes", () => {
  it("draws six unambiguous characters", () => {
    const code = newClassCode((bytes) => bytes.fill(7));
    expect(code).toHaveLength(6);
    expect(isClassCode(code)).toBe(true);
    expect(isClassCode("K7MQ2O")).toBe(false);
    expect(isClassCode("k7mq2x")).toBe(false);
  });
});

describe("assignment links", () => {
  it("round-trips through the link's query", () => {
    const path = assignmentPath(ASSIGNMENT);
    expect(path.startsWith("/play/loading-gate?")).toBe(true);
    expect(parseAssignmentQuery(path.slice(path.indexOf("?")))).toEqual(
      ASSIGNMENT,
    );
  });

  it("drops unknown missions and bad dates, and refuses a link without a valid class", () => {
    expect(
      parseAssignmentQuery(
        "?class=k7mq2x&cn=Lab&m=diverter,nope&due=2026-02-30",
      ),
    ).toEqual({
      code: "K7MQ2X",
      name: "Lab",
      missions: ["diverter"],
      due: null,
    });
    expect(parseAssignmentQuery("?class=K7MQ2X&m=nope")).toBeNull();
    expect(parseAssignmentQuery("?class=bad&m=diverter")).toBeNull();
    expect(parseAssignmentQuery("?m=diverter")).toBeNull();
  });
});

describe("recordRun", () => {
  it("counts runs, keeps completion once reached, and logs each failed run's first failing row", () => {
    let progress = recordRun(undefined, false, 2);
    progress = recordRun(progress, true, null);
    progress = recordRun(progress, false, 0);
    expect(progress).toEqual({ runs: 3, completed: true, failedRows: [2, 0] });
  });

  it("keeps only the latest failed runs", () => {
    let progress = recordRun(undefined, false, 0);
    for (let run = 1; run <= MAX_FAILED_RUNS + 5; run++) {
      progress = recordRun(progress, false, run % 4);
    }
    expect(progress.failedRows).toHaveLength(MAX_FAILED_RUNS);
    expect(progress.runs).toBe(MAX_FAILED_RUNS + 6);
  });
});

describe("progress codes", () => {
  it("round-trips", () => {
    const code = encodeProgress(report());
    expect(code.startsWith("GQP1.")).toBe(true);
    expect(decodeProgress(code)).toEqual({ ok: true, report: report() });
  });

  it("survives spaces and line breaks added by chat apps", () => {
    const code = encodeProgress(report());
    const wrapped = `${code.slice(0, 20)}\n ${code.slice(20)}`;
    expect(decodeProgress(wrapped).ok).toBe(true);
  });

  it("rejects a changed or truncated body by its checksum", () => {
    const code = encodeProgress(report());
    const [prefix, body = "", sum] = code.split(".");
    const flipped = `${body.slice(0, 5)}${body[5] === "A" ? "B" : "A"}${body.slice(6)}`;
    expect(decodeProgress(`${prefix}.${flipped}.${sum}`)).toMatchObject({
      ok: false,
    });
    expect(decodeProgress(code.slice(0, -3)).ok).toBe(false);
    expect(decodeProgress("hello").ok).toBe(false);
  });

  it("rejects a well-formed code whose rows do not exist in the mission", () => {
    const body = btoa(
      JSON.stringify({
        c: "K7MQ2X",
        p: "Otter",
        t: "2026-12-07T12:00:00.000Z",
        m: [["loading-gate", 1, 0, [4]]],
      }),
    ).replace(/=+$/, "");
    expect(decodeProgress(`GQP1.${body}.${checksum(body)}`)).toEqual({
      ok: false,
      reason: "This code's contents could not be read.",
    });
  });
});

describe("the teacher's class", () => {
  it("rejects a code for another class", () => {
    const result = addProgressCode(
      teacherClass(),
      encodeProgress(report({ classCode: "ZZZZZZ" })),
    );
    expect(result).toEqual({
      ok: false,
      reason:
        "This code is for class ZZZZZZ, not K7MQ2X. Open that class to add it.",
    });
  });

  it("replaces an older code from the same pseudonym and refuses an older one", () => {
    const first = addProgressCode(teacherClass(), encodeProgress(report()));
    if (!first.ok) throw new Error(first.reason);
    expect(first.replaced).toBe(false);
    const newer = addProgressCode(
      first.next,
      encodeProgress(
        report({ pseudonym: "otter", issuedAt: "2026-12-07T13:00:00.000Z" }),
      ),
    );
    if (!newer.ok) throw new Error(newer.reason);
    expect(newer.replaced).toBe(true);
    expect(Object.keys(newer.next.students)).toEqual(["otter"]);
    expect(addProgressCode(newer.next, encodeProgress(report())).ok).toBe(
      false,
    );
  });

  it("ignores progress on missions the class did not assign", () => {
    const narrow = { ...teacherClass(), missions: ["diverter" as const] };
    const result = addProgressCode(narrow, encodeProgress(report()));
    if (!result.ok) throw new Error(result.reason);
    expect(Object.keys(result.next.students.otter?.missions ?? {})).toEqual([
      "diverter",
    ]);
  });

  it("summarizes completion and the most common first failing rows", () => {
    let current = teacherClass();
    for (const code of [
      encodeProgress(report()),
      encodeProgress(
        report({
          pseudonym: "Heron",
          missions: {
            "loading-gate": { runs: 2, completed: false, failedRows: [3, 3] },
          },
        }),
      ),
    ]) {
      const added = addProgressCode(current, code);
      if (!added.ok) throw new Error(added.reason);
      current = added.next;
    }
    expect(summarizeClass(current)).toEqual([
      {
        missionId: "loading-gate",
        students: 2,
        completed: 1,
        started: 2,
        runs: 5,
        commonFailures: [
          { row: 3, count: 3 },
          { row: 1, count: 1 },
        ],
      },
      {
        missionId: "diverter",
        students: 2,
        completed: 0,
        started: 1,
        runs: 1,
        commonFailures: [{ row: 3, count: 1 }],
      },
    ]);
    const csv = classCsv(current);
    expect(csv.split("\n")[0]).toBe(
      "pseudonym,code made at,loading-gate completed,loading-gate runs,loading-gate first failing rows,diverter completed,diverter runs,diverter first failing rows",
    );
    expect(csv).toContain("Heron,2026-12-07T12:00:00.000Z,no,2,3 3,,0,");
    expect(parseTeacherClass(JSON.parse(JSON.stringify(current)))).toEqual(
      current,
    );
  });

  it("neutralizes spreadsheet formulas in exported pseudonyms", () => {
    const added = addProgressCode(
      teacherClass(),
      encodeProgress(report({ pseudonym: "=HYPERLINK(1)" })),
    );
    if (!added.ok) throw new Error(added.reason);
    expect(classCsv(added.next)).toContain("'=HYPERLINK(1)");
  });
});
