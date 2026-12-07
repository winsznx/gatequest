"use client";

import {
  type CvScopeSummary,
  IMPORT_LIMITS,
  type ImportResult,
  MAX_FILE_BYTES,
} from "@gatequest/circuitverse";
import { lazy, type ReactElement, Suspense, useRef, useState } from "react";
import { cx } from "@/components/ui/class-names";
import { IconSpinner } from "@/components/ui/icons";
import { Notice } from "@/components/ui/notice";
import { importFromFile, parseFile } from "./cv-client";
import type { ParsedFile } from "./cv-work";
import {
  DropHero,
  FileBar,
  type FileOrigin,
  SAMPLE_FILE,
} from "./import-file-panel";
import { ImportRejected } from "./import-rejected";
import { plural } from "./import-text";
import {
  type LoadProblem,
  parseProblem,
  READ_PROBLEM,
  sampleProblem,
  tooLargeProblem,
} from "./load-problems";
import { defaultOutputs, OutputPicker } from "./output-picker";
import { saveFile } from "./save-file";
import { ScopePicker, scopeTitle } from "./scope-picker";

/**
 * The imported circuit's panel holds the circuit editor, the page's largest part. Nothing
 * needs it until a file is in, so it loads once a file or the sample is asked for.
 */
const importedCircuitModule = () => import("./imported-circuit");
const ImportedCircuit = lazy(() =>
  importedCircuitModule().then((module) => ({
    default: module.ImportedCircuit,
  })),
);

interface LoadedFile {
  /** Changes with every file, so views keyed on it start fresh. */
  id: number;
  name: string;
  type: string;
  /** The bytes exactly as read. Nothing writes to them; the download hands them back. */
  bytes: Uint8Array<ArrayBuffer>;
  origin: FileOrigin;
  parsed: ParsedFile;
}

interface Reading {
  name: string;
  origin: FileOrigin;
}

interface Failure {
  problem: LoadProblem;
  origin: FileOrigin;
}

/** The import for one choice of file, circuit and outputs; null while the worker is on it. */
interface Importing {
  key: string;
  result: ImportResult | null;
}

function importKey(
  file: number,
  scopeId: string,
  outputs: readonly number[],
): string {
  return `${file}:${scopeId}:${outputs.join(",")}`;
}

/** The tab that was open when the file was saved, if it can be imported, else the first that can. */
function defaultScopeId(
  focussedCircuit: string | null,
  scopes: readonly CvScopeSummary[],
): string | null {
  const supported = scopes.filter((scope) => scope.supported);
  const focussed = supported.find((scope) => scope.id === focussedCircuit);
  return (focussed ?? supported[0])?.id ?? null;
}

/** The sample file has more outputs than one import takes; start it on its XOR so it runs at once. */
function initialOutputs(scope: CvScopeSummary, origin: FileOrigin): number[] {
  const outputs = defaultOutputs(scope);
  if (outputs.length > 0 || origin !== "sample") return outputs;
  const sample = scope.outputs.find(
    (output) => output.label === SAMPLE_FILE.output,
  );
  return sample ? [sample.index] : outputs;
}

class SampleFetchError extends Error {}

function reasonOf(error: unknown): string {
  if (error instanceof SampleFetchError) return error.message;
  return "The request didn't reach the server.";
}

function Preparing({ children }: { children: string }): ReactElement {
  return (
    <p
      aria-busy="true"
      className="flex items-center gap-2 rounded-panel border border-dashed border-rule px-4 py-6 text-meta text-graphite"
    >
      <IconSpinner className="shrink-0" />
      {children}
    </p>
  );
}

/**
 * Reads a CircuitVerse project in the browser, lets the learner pick a circuit and its
 * outputs, and shows the import. The file's bytes are kept unchanged for download.
 */
export function CircuitVerseImporter({
  className,
}: {
  className?: string;
}): ReactElement {
  const picker = useRef<HTMLInputElement>(null);
  /** Counts loads, so a slow read that finishes after a newer one is dropped. */
  const loads = useRef(0);
  /**
   * Starting a load swaps the drop zone for the file bar, and a failed one swaps it back,
   * each time unmounting the focused button. The panel that appears next takes focus instead.
   */
  const refocus = useRef(false);
  /** The panel on screen: the drop zone or the file bar. */
  const panel = useRef<HTMLElement | null>(null);
  const [file, setFile] = useState<LoadedFile | null>(null);
  const [reading, setReading] = useState<Reading | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [scopeChoice, setScopeChoice] = useState<string | null>(null);
  const [outputChoice, setOutputChoice] = useState<number[] | null>(null);
  const [importing, setImporting] = useState<Importing | null>(null);

  const parsed = file?.parsed.ok ? file.parsed : null;
  const scopes = parsed?.scopes ?? [];
  const scopeId =
    scopeChoice ??
    (parsed ? defaultScopeId(parsed.focussedCircuit, scopes) : null);
  const scope = scopes.find((candidate) => candidate.id === scopeId) ?? null;
  const outputs = scope ? (outputChoice ?? defaultOutputs(scope)) : [];
  const currentKey =
    file && scope?.supported && outputs.length > 0
      ? importKey(file.id, scope.id, outputs)
      : null;
  const imported =
    importing !== null && importing.key === currentKey ? importing : null;

  /** Imports the chosen circuit in the worker; an answer for an older choice is dropped. */
  function requestImport(
    fileId: number,
    chosen: CvScopeSummary | null,
    picked: readonly number[],
  ): void {
    if (chosen === null || !chosen.supported || picked.length === 0) {
      setImporting(null);
      return;
    }
    const key = importKey(fileId, chosen.id, picked);
    setImporting({ key, result: null });
    importFromFile(fileId, chosen.id, picked).then(
      (result) => {
        if (result === null) return;
        setImporting((current) =>
          current?.key === key ? { key, result } : current,
        );
      },
      () => {
        if (loads.current !== fileId) return;
        setFile(null);
        setFailure({ problem: READ_PROBLEM, origin: "file" });
      },
    );
  }

  /** Focus is somewhere the panel swap would take away: on the panel, or already lost. */
  function focusInPanel(): boolean {
    const active = document.activeElement;
    return (
      active === null ||
      active === document.body ||
      (panel.current?.contains(active) ?? false)
    );
  }

  function start(next: Reading): number {
    loads.current += 1;
    refocus.current = focusInPanel();
    void importedCircuitModule();
    setFile(null);
    setFailure(null);
    setReading(next);
    setScopeChoice(null);
    setOutputChoice(null);
    setImporting(null);
    return loads.current;
  }

  function finish(
    load: number,
    next: Reading,
    type: string,
    buffer: ArrayBuffer,
  ): void {
    if (load !== loads.current) return;
    const bytes = new Uint8Array(buffer);
    parseFile(load, bytes).then(
      (result) => {
        if (load !== loads.current) return;
        // The file bar that took focus for this load stays, so nothing more needs it.
        refocus.current = false;
        setFile({ id: load, ...next, type, bytes, parsed: result });
        setReading(null);
        if (!result.ok) return;
        const first =
          result.scopes.find(
            (candidate) =>
              candidate.id ===
              defaultScopeId(result.focussedCircuit, result.scopes),
          ) ?? null;
        const outputs = first ? initialOutputs(first, next.origin) : [];
        if (first && next.origin === "sample") setOutputChoice(outputs);
        requestImport(load, first, outputs);
      },
      () => fail(load, { problem: READ_PROBLEM, origin: next.origin }),
    );
  }

  function fail(load: number, next: Failure): void {
    if (load !== loads.current) return;
    // The file bar that held focus goes away; the drop zone that replaces it takes it.
    refocus.current = focusInPanel();
    setReading(null);
    setFailure(next);
  }

  function readFile(chosen: File): void {
    const next: Reading = { name: chosen.name, origin: "file" };
    const load = start(next);
    if (chosen.size > MAX_FILE_BYTES) {
      fail(load, { problem: tooLargeProblem(chosen.size), origin: "file" });
      return;
    }
    chosen.arrayBuffer().then(
      (buffer) => finish(load, next, chosen.type, buffer),
      () => fail(load, { problem: READ_PROBLEM, origin: "file" }),
    );
  }

  function loadSample(): void {
    const next: Reading = { name: SAMPLE_FILE.name, origin: "sample" };
    const load = start(next);
    fetch(SAMPLE_FILE.href)
      .then(async (response) => {
        if (!response.ok) {
          throw new SampleFetchError(
            `The server answered HTTP ${response.status}.`,
          );
        }
        const type = response.headers.get("content-type") ?? "";
        return { type, buffer: await response.arrayBuffer() };
      })
      .then(
        ({ type, buffer }) => finish(load, next, type, buffer),
        (error: unknown) =>
          fail(load, {
            problem: sampleProblem(reasonOf(error)),
            origin: "sample",
          }),
      );
  }

  function choose(): void {
    picker.current?.click();
  }

  function holdPanel(element: HTMLElement | null): void {
    panel.current = element;
    if (element === null || !refocus.current) return;
    refocus.current = false;
    element.focus();
  }

  function downloadOriginal(): void {
    if (file === null) return;
    saveFile(file.name, file.bytes, file.type || "application/octet-stream");
  }

  function chooseScope(id: string): void {
    setScopeChoice(id);
    setOutputChoice(null);
    const chosen = scopes.find((candidate) => candidate.id === id) ?? null;
    if (file) {
      requestImport(file.id, chosen, chosen ? defaultOutputs(chosen) : []);
    }
  }

  function chooseOutputs(next: number[]): void {
    setOutputChoice(next);
    if (file) requestImport(file.id, scope, next);
  }

  const status = reading
    ? `Reading ${reading.name}`
    : failure
      ? failure.problem.title
      : file && !file.parsed.ok
        ? parseProblem(file.parsed).title
        : file
          ? `${file.name}: ${plural(scopes.length, "circuit")} found`
          : "";

  return (
    <div className={cx("space-y-6", className)}>
      <input
        ref={picker}
        type="file"
        accept=".cv,.json,application/json"
        tabIndex={-1}
        aria-hidden="true"
        className="sr-only"
        onChange={(event) => {
          const chosen = event.currentTarget.files?.[0];
          // Clearing lets the same file be chosen again after an edit.
          event.currentTarget.value = "";
          if (chosen) readFile(chosen);
        }}
      />
      <output aria-live="polite" className="sr-only">
        {status}
      </output>

      {file === null && reading === null ? (
        <DropHero
          ref={holdPanel}
          onFile={readFile}
          onChoose={choose}
          onSample={loadSample}
          problem={failure?.problem ?? null}
          sampleFailed={failure?.origin === "sample"}
        />
      ) : (
        <FileBar
          ref={holdPanel}
          onFile={readFile}
          onChoose={choose}
          onDownload={downloadOriginal}
          onSample={loadSample}
          file={
            file
              ? {
                  name: file.name,
                  size: file.bytes.byteLength,
                  origin: file.origin,
                  readable: file.parsed.ok,
                }
              : null
          }
          reading={reading}
        />
      )}

      {file && !file.parsed.ok ? (
        <Notice
          tone="fault"
          title={parseProblem(file.parsed).title}
          className="max-w-3xl"
        >
          {parseProblem(file.parsed).detail}
        </Notice>
      ) : null}

      {file && parsed ? (
        <div className="grid gap-8 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)] lg:items-start xl:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
          <div className="space-y-6">
            <ScopePicker
              scopes={scopes}
              value={scope?.id ?? null}
              onChange={chooseScope}
            />
            {scope?.supported &&
            scope.outputs.length >= IMPORT_LIMITS.outputs.max ? (
              <OutputPicker
                scope={scope}
                value={outputs}
                onChange={chooseOutputs}
              />
            ) : null}
          </div>

          <div className="min-w-0">
            {scope === null ? (
              <Notice
                tone="info"
                title="Nothing in this file can be imported yet."
              >
                Each circuit in the list says what stops it. GateQuest imports
                combinational circuits built from basic gates.
              </Notice>
            ) : outputs.length === 0 ? (
              <Notice tone="info" title="Pick the outputs to import.">
                Each output you pick becomes a lamp on the signal board and an
                output bit of the circuit.
              </Notice>
            ) : imported === null || imported.result === null ? (
              <Preparing>{`Rebuilding ${scopeTitle(scope)} from NAND gates`}</Preparing>
            ) : imported.result.ok ? (
              <Suspense
                fallback={<Preparing>Opening the signal board</Preparing>}
              >
                <ImportedCircuit
                  key={`${file.id}:${scope.id}:${imported.result.report.selectedOutputs.join(",")}`}
                  circuit={imported.result.circuit}
                  report={imported.result.report}
                  fileName={file.name}
                />
              </Suspense>
            ) : (
              <ImportRejected
                report={imported.result.report}
                title={scopeTitle(scope)}
              />
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
