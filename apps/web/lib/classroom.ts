import { MISSIONS, type MissionId } from "@gatequest/content";

/**
 * Classes without a server. A teacher's class lives in the teacher's browser; the assignment link
 * carries the class code, name, missions and due date and nothing about any student. A student's
 * progress lives in the student's browser and reaches the teacher only as a progress code the
 * student chooses to hand over. The code holds a pseudonym the student typed, and per assigned
 * mission the number of test runs, whether a run passed every case, and the first failing input
 * row of each failed run: rows only, never the circuit.
 */

export const CLASS_CODE_LENGTH = 6;
/** Unambiguous upper-case letters and digits: no 0/O, 1/I/L. */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CLASS_CODE = new RegExp(`^[${CODE_ALPHABET}]{${CLASS_CODE_LENGTH}}$`);
const DUE_DATE = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_CLASS_NAME = 60;
export const MAX_PSEUDONYM = 32;
/** First-failing rows kept per mission in a code; older ones drop off first. */
export const MAX_FAILED_RUNS = 24;
const MAX_RUNS = 9999;

const PROGRESS_PREFIX = "GQP1";

const MISSION_IDS: readonly MissionId[] = MISSIONS.map((mission) => mission.id);

export interface Assignment {
  code: string;
  name: string;
  missions: MissionId[];
  /** YYYY-MM-DD, or null. */
  due: string | null;
}

export interface MissionProgress {
  runs: number;
  completed: boolean;
  /** The first failing packed input row of each failed run, oldest first. */
  failedRows: number[];
}

export type ProgressByMission = Partial<Record<MissionId, MissionProgress>>;

export interface ProgressReport {
  classCode: string;
  pseudonym: string;
  /** ISO time the code was made in the student's browser. */
  issuedAt: string;
  missions: ProgressByMission;
}

export function isMissionId(value: unknown): value is MissionId {
  return typeof value === "string" && MISSION_IDS.some((id) => id === value);
}

export function isClassCode(value: unknown): value is string {
  return typeof value === "string" && CLASS_CODE.test(value);
}

export function normalizeClassCode(value: string): string {
  return value.trim().toUpperCase();
}

/** A random class code from crypto.getRandomValues. */
export function newClassCode(
  random: (bytes: Uint8Array) => Uint8Array = (bytes) =>
    crypto.getRandomValues(bytes),
): string {
  const bytes = random(new Uint8Array(CLASS_CODE_LENGTH));
  return Array.from(
    bytes,
    (byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length],
  ).join("");
}

export function cleanText(value: string, max: number): string {
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

function isDueDate(value: unknown): value is string {
  if (typeof value !== "string" || !DUE_DATE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

/** Missions in campaign order, each once. */
export function orderMissions(ids: readonly MissionId[]): MissionId[] {
  return MISSION_IDS.filter((id) => ids.includes(id));
}

// ----------------------------------------------------------------- assignment links

/** The query an assignment link carries. Nothing in it is about a student. */
export function assignmentQuery(assignment: Assignment): string {
  const params = new URLSearchParams();
  params.set("class", assignment.code);
  params.set("cn", assignment.name);
  params.set("m", assignment.missions.join(","));
  if (assignment.due !== null) params.set("due", assignment.due);
  return params.toString();
}

/** The path of the assignment link: the first assigned mission with the assignment's query. */
export function assignmentPath(assignment: Assignment): string {
  const first = assignment.missions[0] ?? MISSION_IDS[0];
  return `/play/${first}?${assignmentQuery(assignment)}`;
}

/** The assignment in a link's query, or null when it has none or it does not parse. */
export function parseAssignmentQuery(search: string): Assignment | null {
  const params = new URLSearchParams(search);
  const code = params.get("class");
  if (code === null) return null;
  const normalized = normalizeClassCode(code);
  if (!isClassCode(normalized)) return null;
  const missions = orderMissions(
    (params.get("m") ?? "").split(",").filter(isMissionId),
  );
  if (missions.length === 0) return null;
  const due = params.get("due");
  return {
    code: normalized,
    name: cleanText(params.get("cn") ?? "", MAX_CLASS_NAME) || normalized,
    missions,
    due: isDueDate(due) ? due : null,
  };
}

export function parseAssignment(value: unknown): Assignment | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (!isClassCode(record.code) || typeof record.name !== "string") return null;
  if (!Array.isArray(record.missions)) return null;
  const missions = orderMissions(record.missions.filter(isMissionId));
  if (missions.length === 0) return null;
  return {
    code: record.code,
    name: cleanText(record.name, MAX_CLASS_NAME) || record.code,
    missions,
    due: isDueDate(record.due) ? record.due : null,
  };
}

// ----------------------------------------------------------------- recording runs

/** The mission's progress after one more "Run all cases". */
export function recordRun(
  previous: MissionProgress | undefined,
  passed: boolean,
  firstFailingRow: number | null,
): MissionProgress {
  const base = previous ?? { runs: 0, completed: false, failedRows: [] };
  const failedRows =
    passed || firstFailingRow === null
      ? base.failedRows
      : [...base.failedRows, firstFailingRow].slice(-MAX_FAILED_RUNS);
  return {
    runs: Math.min(base.runs + 1, MAX_RUNS),
    completed: base.completed || passed,
    failedRows,
  };
}

// ----------------------------------------------------------------- progress codes

/** FNV-1a 32-bit over the UTF-16 code units, as 8 hex digits. Catches typos and truncation, not forgery. */
export function checksum(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

function fromBase64Url(text: string): string | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  try {
    const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

type WireMission = [MissionId, number, 0 | 1, number[]];

interface WireReport {
  c: string;
  p: string;
  t: string;
  m: WireMission[];
}

/** GQP1.<base64url JSON>.<checksum of the JSON part>. */
export function encodeProgress(report: ProgressReport): string {
  const wire: WireReport = {
    c: report.classCode,
    p: report.pseudonym,
    t: report.issuedAt,
    m: orderMissions(Object.keys(report.missions).filter(isMissionId)).flatMap(
      (id): WireMission[] => {
        const progress = report.missions[id];
        return progress === undefined
          ? []
          : [
              [
                id,
                progress.runs,
                progress.completed ? 1 : 0,
                progress.failedRows,
              ],
            ];
      },
    ),
  };
  const body = toBase64Url(JSON.stringify(wire));
  return `${PROGRESS_PREFIX}.${body}.${checksum(body)}`;
}

export type DecodeResult =
  | { ok: true; report: ProgressReport }
  | { ok: false; reason: string };

function rowCount(id: MissionId): number {
  return MISSIONS.find((mission) => mission.id === id)?.expected.length ?? 0;
}

function isCount(value: unknown, max: number): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= max
  );
}

export function decodeProgress(code: string): DecodeResult {
  const parts = code.replace(/\s+/g, "").split(".");
  if (parts.length !== 3 || parts[0] !== PROGRESS_PREFIX) {
    return {
      ok: false,
      reason: "This is not a GateQuest progress code. Codes start with GQP1.",
    };
  }
  const [, body = "", sum] = parts;
  if (body === "" || checksum(body) !== sum) {
    return {
      ok: false,
      reason:
        "This code is damaged or incomplete. Ask the student to copy it again.",
    };
  }
  const json = fromBase64Url(body);
  let wire: unknown;
  try {
    wire = json === null ? null : JSON.parse(json);
  } catch {
    wire = null;
  }
  const report = parseWire(wire);
  return report === null
    ? { ok: false, reason: "This code's contents could not be read." }
    : { ok: true, report };
}

function parseMissionProgress(
  id: MissionId,
  runs: unknown,
  completed: unknown,
  failedRows: unknown,
): MissionProgress | null {
  if (!isCount(runs, MAX_RUNS) || (completed !== 0 && completed !== 1)) {
    return null;
  }
  const rows = rowCount(id);
  if (
    !Array.isArray(failedRows) ||
    failedRows.length > MAX_FAILED_RUNS ||
    !failedRows.every((row) => isCount(row, rows - 1))
  ) {
    return null;
  }
  return { runs, completed: completed === 1, failedRows: [...failedRows] };
}

function parseWire(value: unknown): ProgressReport | null {
  if (typeof value !== "object" || value === null) return null;
  const wire = value as Record<string, unknown>;
  if (!isClassCode(wire.c) || typeof wire.p !== "string") return null;
  const pseudonym = cleanText(wire.p, MAX_PSEUDONYM);
  if (pseudonym === "") return null;
  if (typeof wire.t !== "string" || Number.isNaN(Date.parse(wire.t))) {
    return null;
  }
  if (!Array.isArray(wire.m)) return null;
  const missions: ProgressByMission = {};
  for (const entry of wire.m) {
    if (!Array.isArray(entry) || entry.length !== 4) return null;
    const [id, runs, completed, failedRows] = entry;
    if (!isMissionId(id) || missions[id] !== undefined) return null;
    const progress = parseMissionProgress(id, runs, completed, failedRows);
    if (progress === null) return null;
    missions[id] = progress;
  }
  return { classCode: wire.c, pseudonym, issuedAt: wire.t, missions };
}

// ----------------------------------------------------------------- the teacher's class

export interface StudentEntry {
  pseudonym: string;
  issuedAt: string;
  missions: ProgressByMission;
}

export interface TeacherClass extends Assignment {
  createdAt: string;
  /** Keyed by the lower-cased pseudonym, so a newer code from the same student replaces the older one. */
  students: Record<string, StudentEntry>;
}

export type AddCodeResult =
  | { ok: true; next: TeacherClass; replaced: boolean; pseudonym: string }
  | { ok: false; reason: string };

export function addProgressCode(
  teacherClass: TeacherClass,
  code: string,
): AddCodeResult {
  const decoded = decodeProgress(code);
  if (!decoded.ok) return decoded;
  const { report } = decoded;
  if (report.classCode !== teacherClass.code) {
    return {
      ok: false,
      reason: `This code is for class ${report.classCode}, not ${teacherClass.code}. Open that class to add it.`,
    };
  }
  const key = report.pseudonym.toLowerCase();
  const existing = teacherClass.students[key];
  if (existing !== undefined && existing.issuedAt > report.issuedAt) {
    return {
      ok: false,
      reason: `${existing.pseudonym} already has a newer code in this class.`,
    };
  }
  const missions: ProgressByMission = {};
  for (const id of teacherClass.missions) {
    const progress = report.missions[id];
    if (progress !== undefined) missions[id] = progress;
  }
  return {
    ok: true,
    replaced: existing !== undefined,
    pseudonym: report.pseudonym,
    next: {
      ...teacherClass,
      students: {
        ...teacherClass.students,
        [key]: {
          pseudonym: report.pseudonym,
          issuedAt: report.issuedAt,
          missions,
        },
      },
    },
  };
}

export interface MissionSummary {
  missionId: MissionId;
  students: number;
  completed: number;
  /** Students with at least one run. */
  started: number;
  runs: number;
  /** First-failing rows over every failed run, most common first, ties by row. */
  commonFailures: { row: number; count: number }[];
}

export function summarizeClass(teacherClass: TeacherClass): MissionSummary[] {
  const students = Object.values(teacherClass.students);
  return teacherClass.missions.map((missionId) => {
    const counts = new Map<number, number>();
    let completed = 0;
    let started = 0;
    let runs = 0;
    for (const student of students) {
      const progress = student.missions[missionId];
      if (progress === undefined) continue;
      if (progress.completed) completed++;
      if (progress.runs > 0) started++;
      runs += progress.runs;
      for (const row of progress.failedRows) {
        counts.set(row, (counts.get(row) ?? 0) + 1);
      }
    }
    return {
      missionId,
      students: students.length,
      completed,
      started,
      runs,
      commonFailures: [...counts.entries()]
        .map(([row, count]) => ({ row, count }))
        .sort((a, b) => b.count - a.count || a.row - b.row),
    };
  });
}

function csvCell(value: string | number): string {
  const text = String(value);
  // A leading = + - @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return /[",\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function classCsv(teacherClass: TeacherClass): string {
  const header = ["pseudonym", "code made at"];
  for (const id of teacherClass.missions) {
    header.push(`${id} completed`, `${id} runs`, `${id} first failing rows`);
  }
  const lines = [header.map(csvCell).join(",")];
  const students = Object.values(teacherClass.students).sort((a, b) =>
    a.pseudonym.localeCompare(b.pseudonym),
  );
  for (const student of students) {
    const cells: (string | number)[] = [student.pseudonym, student.issuedAt];
    for (const id of teacherClass.missions) {
      const progress = student.missions[id];
      cells.push(
        progress === undefined ? "" : progress.completed ? "yes" : "no",
        progress?.runs ?? 0,
        progress?.failedRows.join(" ") ?? "",
      );
    }
    lines.push(cells.map(csvCell).join(","));
  }
  return `${lines.join("\n")}\n`;
}

export function parseTeacherClass(value: unknown): TeacherClass | null {
  const assignment = parseAssignment(value);
  if (assignment === null) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.createdAt !== "string") return null;
  const students: Record<string, StudentEntry> = {};
  const stored =
    typeof record.students === "object" && record.students !== null
      ? Object.values(record.students)
      : [];
  for (const entry of stored) {
    const student = parseStudentEntry(entry);
    if (student !== null) students[student.pseudonym.toLowerCase()] = student;
  }
  return { ...assignment, createdAt: record.createdAt, students };
}

function parseStudentEntry(value: unknown): StudentEntry | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.pseudonym !== "string") return null;
  const pseudonym = cleanText(record.pseudonym, MAX_PSEUDONYM);
  if (pseudonym === "" || typeof record.issuedAt !== "string") return null;
  if (typeof record.missions !== "object" || record.missions === null) {
    return null;
  }
  const missions: ProgressByMission = {};
  for (const [id, stored] of Object.entries(record.missions)) {
    if (!isMissionId(id) || typeof stored !== "object" || stored === null) {
      return null;
    }
    const progress = stored as Record<string, unknown>;
    const parsed = parseMissionProgress(
      id,
      progress.runs,
      progress.completed === true ? 1 : progress.completed === false ? 0 : -1,
      progress.failedRows,
    );
    if (parsed === null) return null;
    missions[id] = parsed;
  }
  return { pseudonym, issuedAt: record.issuedAt, missions };
}
