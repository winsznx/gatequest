"use client";

import type { MissionId } from "@gatequest/content";
import { useMemo, useSyncExternalStore } from "react";
import {
  type Assignment,
  isMissionId,
  type MissionProgress,
  type ProgressByMission,
  parseAssignment,
  parseTeacherClass,
  recordRun,
  type TeacherClass,
} from "./classroom";
import { browserStore } from "./draft-storage";

/** The class the student joined last, from an assignment link. */
export const ACTIVE_CLASS_KEY = "gatequest:class:active";
/** The student's own runs per class code: pseudonym and per-mission progress. */
export const CLASS_PROGRESS_PREFIX = "gatequest:class:progress:";
/** Every class the teacher made in this browser. */
export const TEACHER_CLASSES_KEY = "gatequest:teach:classes";

const listeners = new Map<string, Set<() => void>>();

function notify(key: string): void {
  for (const listener of listeners.get(key) ?? []) listener();
}

function subscribe(key: string, onChange: () => void): () => void {
  let set = listeners.get(key);
  if (set === undefined) {
    set = new Set();
    listeners.set(key, set);
  }
  set.add(onChange);
  const onStorage = (event: StorageEvent): void => {
    if (event.key === key || event.key === null) onChange();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    set.delete(onChange);
    window.removeEventListener("storage", onStorage);
  };
}

function readRaw(key: string): string | null {
  return browserStore("local")?.getItem(key) ?? null;
}

/** False when the browser refused to store it (private mode quota, blocked site data). */
function writeRaw(key: string, value: string | null): boolean {
  const store = browserStore("local");
  if (store === null) return false;
  try {
    if (value === null) store.removeItem(key);
    else store.setItem(key, value);
  } catch {
    return false;
  } finally {
    notify(key);
  }
  return true;
}

function parseJson(raw: string | null): unknown {
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

const NO_VALUE = (): null => null;

/** The raw stored string, null on the server and during hydration. Strings compare by value, so the snapshot is stable. */
function useStoredRaw(key: string): string | null {
  return useSyncExternalStore(
    (onChange) => subscribe(key, onChange),
    () => readRaw(key),
    NO_VALUE,
  );
}

// ----------------------------------------------------------------- student side

export interface StudentProgress {
  pseudonym: string;
  missions: ProgressByMission;
}

function parseStudentProgress(value: unknown): StudentProgress {
  const empty: StudentProgress = { pseudonym: "", missions: {} };
  if (typeof value !== "object" || value === null) return empty;
  const record = value as Record<string, unknown>;
  const missions: ProgressByMission = {};
  if (typeof record.missions === "object" && record.missions !== null) {
    for (const [id, stored] of Object.entries(record.missions)) {
      const progress = stored as Partial<MissionProgress> | null;
      if (
        isMissionId(id) &&
        progress !== null &&
        typeof progress.runs === "number" &&
        typeof progress.completed === "boolean" &&
        Array.isArray(progress.failedRows)
      ) {
        missions[id] = {
          runs: progress.runs,
          completed: progress.completed,
          failedRows: progress.failedRows.filter((row): row is number =>
            Number.isInteger(row),
          ),
        };
      }
    }
  }
  return {
    pseudonym: typeof record.pseudonym === "string" ? record.pseudonym : "",
    missions,
  };
}

export function useActiveAssignment(): Assignment | null {
  const raw = useStoredRaw(ACTIVE_CLASS_KEY);
  return useMemo(() => parseAssignment(parseJson(raw)), [raw]);
}

export function joinAssignment(assignment: Assignment): void {
  if (readRaw(ACTIVE_CLASS_KEY) === JSON.stringify(assignment)) return;
  writeRaw(ACTIVE_CLASS_KEY, JSON.stringify(assignment));
}

/** Stops showing the class in the workshop. The student's progress for it stays in this browser. */
export function leaveAssignment(): void {
  writeRaw(ACTIVE_CLASS_KEY, null);
}

export function useStudentProgress(classCode: string | null): StudentProgress {
  const raw = useStoredRaw(`${CLASS_PROGRESS_PREFIX}${classCode ?? ""}`);
  return useMemo(() => parseStudentProgress(parseJson(raw)), [raw]);
}

function updateStudentProgress(
  classCode: string,
  update: (current: StudentProgress) => StudentProgress,
): void {
  const key = `${CLASS_PROGRESS_PREFIX}${classCode}`;
  const next = update(parseStudentProgress(parseJson(readRaw(key))));
  writeRaw(key, JSON.stringify(next));
}

export function setPseudonym(classCode: string, pseudonym: string): void {
  updateStudentProgress(classCode, (current) => ({ ...current, pseudonym }));
}

/**
 * Records one "Run all cases" for the active class, when that class assigned this mission.
 * Called from the run's event handler, so a run is counted exactly once.
 */
export function recordAssignedRun(
  missionId: MissionId,
  passed: boolean,
  firstFailingRow: number | null,
): void {
  const assignment = parseAssignment(parseJson(readRaw(ACTIVE_CLASS_KEY)));
  if (assignment === null || !assignment.missions.includes(missionId)) return;
  updateStudentProgress(assignment.code, (current) => ({
    ...current,
    missions: {
      ...current.missions,
      [missionId]: recordRun(
        current.missions[missionId],
        passed,
        firstFailingRow,
      ),
    },
  }));
}

// ----------------------------------------------------------------- teacher side

export function useTeacherClasses(): TeacherClass[] | null {
  const raw = useStoredRaw(TEACHER_CLASSES_KEY);
  const hydrated = useSyncExternalStore(
    (onChange) => subscribe(TEACHER_CLASSES_KEY, onChange),
    () => true,
    () => false,
  );
  return useMemo(() => (hydrated ? parseClasses(raw) : null), [raw, hydrated]);
}

function readTeacherClasses(): TeacherClass[] {
  return parseClasses(readRaw(TEACHER_CLASSES_KEY));
}

function parseClasses(raw: string | null): TeacherClass[] {
  const parsed = parseJson(raw);
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((entry) => {
    const teacherClass = parseTeacherClass(entry);
    return teacherClass === null ? [] : [teacherClass];
  });
}

/** Adds or replaces the class with this code. False when the browser would not store it. */
export function saveTeacherClass(teacherClass: TeacherClass): boolean {
  const others = readTeacherClasses().filter(
    (existing) => existing.code !== teacherClass.code,
  );
  return writeRaw(
    TEACHER_CLASSES_KEY,
    JSON.stringify([teacherClass, ...others]),
  );
}

/** Deletes this class and only this class from this browser. */
export function deleteTeacherClass(code: string): void {
  writeRaw(
    TEACHER_CLASSES_KEY,
    JSON.stringify(readTeacherClasses().filter((entry) => entry.code !== code)),
  );
}
