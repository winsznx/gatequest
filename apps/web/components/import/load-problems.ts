import { MAX_FILE_BYTES, type ParseResult } from "@gatequest/circuitverse";

/** What went wrong while getting a file into the importer, and what to do next. */
export interface LoadProblem {
  title: string;
  detail: string;
}

type ParseFailure = Extract<ParseResult, { ok: false }>;

const MEGABYTE = 1024 * 1024;

function megabytes(bytes: number): string {
  return `${(bytes / MEGABYTE).toFixed(1)} MB`;
}

export const MAX_FILE_LABEL = `${MAX_FILE_BYTES / MEGABYTE} MB`;

/** Checked before the file is read, so a huge file never reaches memory. */
export function tooLargeProblem(size: number): LoadProblem {
  return {
    title: `This file is ${megabytes(size)}, over the ${MAX_FILE_LABEL} limit.`,
    detail:
      "CircuitVerse projects are usually far smaller. Check that you picked a project file saved from CircuitVerse.",
  };
}

export const READ_PROBLEM: LoadProblem = {
  title: "The browser couldn't read this file.",
  detail:
    "Choose it again. If it still fails, save a fresh copy from CircuitVerse and use that one.",
};

export function sampleProblem(reason: string): LoadProblem {
  return {
    title: "The sample file didn't load.",
    detail: `${reason} Try again.`,
  };
}

/**
 * Copy for each way parseCvFile refuses a file. The importer's own message is kept where it
 * names something specific about the file.
 */
export function parseProblem(failure: ParseFailure): LoadProblem {
  switch (failure.code) {
    case "CANONICAL_NOT_SUPPORTED":
      return {
        title: "CircuitVerse's newer Canonical v1 export isn't supported yet.",
        detail:
          "Export from the classic editor, which writes the legacy format.",
      };
    case "NOT_JSON":
      return {
        title: "This file isn't JSON.",
        detail:
          "A CircuitVerse .cv file is plain JSON text. Check that you picked a project saved from CircuitVerse and that nothing edited it since.",
      };
    case "NOT_TEXT":
      return {
        title: "This file isn't text.",
        detail:
          "A CircuitVerse .cv file is plain JSON text, and this file can't be read as UTF-8. Check that you picked the right file.",
      };
    case "UNKNOWN_LAYOUT":
      return {
        title: "This JSON isn't a CircuitVerse project.",
        detail:
          'It has no "scopes" list, which every classic CircuitVerse save has. Save the project from CircuitVerse and use that file.',
      };
    case "INVALID_PROJECT":
      return {
        title: "This CircuitVerse project can't be read.",
        detail: failure.message,
      };
    case "FILE_TOO_LARGE":
      return { title: "This file is too large.", detail: failure.message };
  }
}
