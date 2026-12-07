"use client";

import type { ReactElement, Ref } from "react";
import { Button } from "@/components/ui/button";
import { cx } from "@/components/ui/class-names";
import { IconSpinner, IconUpload } from "@/components/ui/icons";
import { Notice } from "@/components/ui/notice";
import { grouped } from "./import-text";
import { type LoadProblem, MAX_FILE_LABEL } from "./load-problems";
import { useFileDrop } from "./use-file-drop";

/** CircuitVerse's own gates fixture, served from public/samples with its MIT license. */
export const SAMPLE_FILE = {
  href: "/samples/gates-circuitdata.cv",
  name: "gates-circuitdata.cv",
  /** The output picked on load, so the sample runs at once: its XOR. */
  output: "out6",
  licenseHref: "/samples/LICENSE-CircuitVerse.txt",
  sourceHref:
    "https://github.com/CircuitVerse/CircuitVerse/blob/6f725c5a924dc0b73527215eb5aa0618e45330e1/simulator/spec/circuits/gates-circuitdata.json",
} as const;

export type FileOrigin = "file" | "sample";

const LINK =
  "rounded-chip text-ink underline decoration-graphite/50 underline-offset-2 hover:decoration-current";

export function SampleAttribution({
  className,
}: {
  className?: string;
}): ReactElement {
  return (
    <p className={cx("text-meta text-graphite", className)}>
      The sample is{" "}
      <a
        href={SAMPLE_FILE.sourceHref}
        target="_blank"
        rel="noreferrer"
        className={LINK}
      >
        CircuitVerse&apos;s gates test fixture
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
      , used under the{" "}
      <a href={SAMPLE_FILE.licenseHref} className={LINK}>
        MIT license
      </a>
      .
    </p>
  );
}

interface DropHeroProps {
  /** Receives focus when the hero replaces the control that had it. */
  ref?: Ref<HTMLElement>;
  onFile: (file: File) => void;
  onChoose: () => void;
  onSample: () => void;
  problem: LoadProblem | null;
  /** The problem came from loading the sample, so retrying means loading it again. */
  sampleFailed: boolean;
}

/** The empty state: one large target for a dropped file, with a picker and the sample. */
export function DropHero({
  ref,
  onFile,
  onChoose,
  onSample,
  problem,
  sampleFailed,
}: DropHeroProps): ReactElement {
  const drop = useFileDrop(onFile);
  return (
    <section
      ref={ref}
      tabIndex={-1}
      aria-labelledby="import-drop-title"
      {...drop.handlers}
      className={cx(
        "max-w-3xl rounded-panel border-2 border-dashed px-5 py-8 transition-colors duration-150 md:px-8 md:py-10",
        drop.active
          ? "border-signal-hi-ink bg-signal-hi/8"
          : "border-rule bg-paper",
      )}
    >
      <div className="flex flex-col gap-5 sm:flex-row sm:items-start sm:gap-6">
        <span
          aria-hidden="true"
          className="flex size-12 shrink-0 items-center justify-center rounded-control border border-rule bg-tray text-signal-hi-ink"
        >
          <IconUpload size={22} />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id="import-drop-title" className="text-h3">
            Drop a .cv file here
          </h2>
          <p className="mt-1 max-w-measure text-graphite">
            Or choose one from this device. Files up to {MAX_FILE_LABEL} are
            read in this browser and never uploaded.
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            <Button variant="primary" onClick={onChoose}>
              Choose a file
            </Button>
            <Button onClick={onSample}>Try the sample file</Button>
          </div>
          <SampleAttribution className="mt-3" />
          {problem ? (
            <Notice
              tone="fault"
              title={problem.title}
              live
              className="mt-5"
              action={
                sampleFailed ? (
                  <Button size="sm" onClick={onSample}>
                    Load the sample again
                  </Button>
                ) : undefined
              }
            >
              {problem.detail}
            </Notice>
          ) : null}
        </div>
      </div>
    </section>
  );
}

interface FileBarProps {
  /** Receives focus when the bar replaces the control that had it. */
  ref?: Ref<HTMLElement>;
  onFile: (file: File) => void;
  onChoose: () => void;
  onDownload: () => void;
  onSample: () => void;
  file: {
    name: string;
    size: number;
    origin: FileOrigin;
    /** False when the file could not be read as a CircuitVerse project. */
    readable: boolean;
  } | null;
  /** A file being read; it replaces `file` once read. */
  reading: { name: string; origin: FileOrigin } | null;
}

/**
 * The loaded file, its original bytes for download, and a target for the next one. When
 * the file could not be read, giving its bytes back helps nobody, so the bar offers another
 * file or the sample instead.
 */
export function FileBar({
  ref,
  onFile,
  onChoose,
  onDownload,
  onSample,
  file,
  reading,
}: FileBarProps): ReactElement {
  const drop = useFileDrop(onFile);
  const name = reading?.name ?? file?.name ?? "";

  return (
    <section
      ref={ref}
      tabIndex={-1}
      aria-label="File"
      {...drop.handlers}
      className={cx(
        "flex flex-wrap items-center gap-x-4 gap-y-3 rounded-panel border px-4 py-3 transition-colors duration-150",
        drop.active
          ? "border-signal-hi-ink bg-signal-hi/8"
          : "border-rule bg-paper",
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        {reading ? (
          <IconSpinner size={18} className="mt-0.5 shrink-0 text-graphite" />
        ) : null}
        <div className="min-w-0">
          <p className="truncate font-medium text-ink" title={name}>
            {name}
          </p>
          <p className="text-meta text-graphite">
            {reading
              ? reading.origin === "sample"
                ? "Loading the sample file"
                : "Reading the file in this browser"
              : file
                ? `${grouped(file.size)} bytes${file.origin === "sample" ? ", CircuitVerse test fixture (MIT)" : ""}. Drop another file here to replace it.`
                : null}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {file && !reading && file.readable ? (
          <>
            <Button size="sm" onClick={onDownload}>
              Download original file
            </Button>
            <Button size="sm" variant="quiet" onClick={onChoose}>
              Choose another file
            </Button>
          </>
        ) : (
          <>
            <Button size="sm" onClick={onChoose}>
              Choose another file
            </Button>
            {file && !reading ? (
              <Button size="sm" onClick={onSample}>
                Try the sample file
              </Button>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
