import {
  type CvProject,
  type CvScopeSummary,
  type ImportResult,
  importScope,
  listScopes,
  type ParseResult,
  parseCvFile,
} from "@gatequest/circuitverse";

/**
 * The importer's heavy work, which runs in a Web Worker (cv-worker.ts) so a large file never
 * freezes the page. The parsed project stays where it was parsed, and later imports refer to
 * it by the file id it was loaded under.
 */

export type CvRequest =
  | { id: number; kind: "parse"; file: number; bytes: Uint8Array }
  | {
      id: number;
      kind: "import";
      file: number;
      scopeId: string;
      outputs: number[];
    };

/** What the page needs from a parsed file: the circuits in it, or why it was refused. */
export type ParsedFile =
  | { ok: true; focussedCircuit: string | null; scopes: CvScopeSummary[] }
  | Extract<ParseResult, { ok: false }>;

export type CvResponse =
  | { id: number; kind: "parsed"; parsed: ParsedFile }
  | { id: number; kind: "imported"; result: ImportResult }
  /** An import for a file that is no longer the loaded one. */
  | { id: number; kind: "stale" }
  /** The importer threw, which its own tests say it never should. */
  | { id: number; kind: "crashed"; message: string };

export function createCvWork(): (request: CvRequest) => CvResponse {
  let loaded: { file: number; project: CvProject } | null = null;

  function run(request: CvRequest): CvResponse {
    if (request.kind === "parse") {
      const parse = parseCvFile(request.bytes);
      if (!parse.ok) {
        loaded = null;
        return { id: request.id, kind: "parsed", parsed: parse };
      }
      loaded = { file: request.file, project: parse.project };
      return {
        id: request.id,
        kind: "parsed",
        parsed: {
          ok: true,
          focussedCircuit: parse.project.focussedCircuit,
          scopes: listScopes(parse.project),
        },
      };
    }
    if (loaded === null || loaded.file !== request.file) {
      return { id: request.id, kind: "stale" };
    }
    return {
      id: request.id,
      kind: "imported",
      result: importScope(loaded.project, request.scopeId, {
        outputs: request.outputs,
      }),
    };
  }

  return (request) => {
    try {
      return run(request);
    } catch (error) {
      return {
        id: request.id,
        kind: "crashed",
        message: error instanceof Error ? error.message : String(error),
      };
    }
  };
}
