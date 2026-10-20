import type { ImportResult } from "@gatequest/circuitverse";
import {
  type CvRequest,
  type CvResponse,
  createCvWork,
  type ParsedFile,
} from "./cv-work";

/**
 * Sends the importer's work to a Web Worker, one per tab, started on the first file. Where
 * a worker cannot start, or stops, the same work runs on the page instead: slower for a big
 * file, but never stuck.
 */

interface Waiting {
  request: CvRequest;
  answer: (response: CvResponse) => void;
}

let worker: Worker | null | undefined;
let inline: ((request: CvRequest) => CvResponse) | null = null;
/** The last parse, so the page can take over the loaded file if the worker stops. */
let lastParse: CvRequest | null = null;
const waiting = new Map<number, Waiting>();
let nextId = 1;

function runInline(request: CvRequest): CvResponse {
  if (inline === null) {
    inline = createCvWork();
    // The worker held the loaded project; the page loads it again before importing from it.
    if (request.kind === "import" && lastParse !== null) inline(lastParse);
  }
  return inline(request);
}

function workerStopped(): void {
  worker = null;
  const orphans = [...waiting.values()];
  waiting.clear();
  for (const { request, answer } of orphans) answer(runInline(request));
}

function startWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    const started = new Worker(new URL("./cv-worker.ts", import.meta.url), {
      type: "module",
    });
    started.addEventListener("message", (event: MessageEvent<CvResponse>) => {
      const entry = waiting.get(event.data.id);
      waiting.delete(event.data.id);
      entry?.answer(event.data);
    });
    started.addEventListener("error", workerStopped);
    worker = started;
  } catch {
    // Workers can be refused, for example by a content security policy; the page does the work.
    worker = null;
  }
  return worker;
}

function send(request: CvRequest): Promise<CvResponse> {
  if (request.kind === "parse") lastParse = request;
  const target = startWorker();
  if (target === null) return Promise.resolve(runInline(request));
  return new Promise((answer) => {
    waiting.set(request.id, { request, answer });
    target.postMessage(request);
  });
}

export class CvReadError extends Error {}

/** Parses a .cv file and lists its circuits. `file` names the load; imports refer to it. */
export async function parseFile(
  file: number,
  bytes: Uint8Array,
): Promise<ParsedFile> {
  const response = await send({ id: nextId++, kind: "parse", file, bytes });
  if (response.kind === "parsed") return response.parsed;
  throw new CvReadError(
    response.kind === "crashed" ? response.message : "The file was not read.",
  );
}

/** Imports one circuit of the loaded file; null when a newer file has replaced it. */
export async function importFromFile(
  file: number,
  scopeId: string,
  outputs: readonly number[],
): Promise<ImportResult | null> {
  const response = await send({
    id: nextId++,
    kind: "import",
    file,
    scopeId,
    outputs: [...outputs],
  });
  if (response.kind === "imported") return response.result;
  if (response.kind === "stale") return null;
  throw new CvReadError(
    response.kind === "crashed"
      ? response.message
      : "The circuit was not imported.",
  );
}
