"use client";

import { type ReactElement, type ReactNode, useId } from "react";
import { Button } from "@/components/ui/button";
import { cx } from "@/components/ui/class-names";
import { IconBrowser, IconCaution } from "@/components/ui/icons";

/**
 * "browser" after the last write went through, "blocked" when this browser refuses
 * storage outright, "failed" when it accepts some writes but refused the last one, such
 * as when its storage for the site is full.
 */
export type DraftSaving = "browser" | "blocked" | "failed" | "not-saved";

const SAVING_WORDS: Record<DraftSaving, string> = {
  browser: "Saved in this browser",
  blocked:
    "Not saved: this browser blocks storage. Download the draft to keep it.",
  failed:
    "Not saved: this browser refused to store your last change. Download the draft to keep it.",
  "not-saved": "Changes here are not saved. Download the circuit to keep them.",
};

interface DraftBarProps {
  saving: DraftSaving;
  resetLabel: string;
  canReset: boolean;
  onReset: () => void;
  onDownload: () => void;
  /** What the last board-wide action did, until the board changes again. */
  message: string | null;
  notice?: ReactNode;
}

/** Where the draft lives, and the board-wide actions: reset (undoable) and download. */
export function DraftBar({
  saving,
  resetLabel,
  canReset,
  onReset,
  onDownload,
  message,
  notice,
}: DraftBarProps): ReactElement {
  const noteId = useId();
  const saved = saving === "browser";
  return (
    <div className="space-y-2">
      {notice}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {/* A refused write is announced when it happens, not only shown. */}
        <output
          className={cx(
            "flex min-w-0 items-center gap-1.5 text-meta",
            saved ? "text-graphite" : "text-caution-ink",
          )}
        >
          {saved ? (
            <IconBrowser className="shrink-0" />
          ) : (
            <IconCaution className="shrink-0" />
          )}
          {SAVING_WORDS[saving]}
        </output>
        <div className="flex flex-wrap gap-2 sm:ml-auto">
          <Button size="sm" disabled={!canReset} onClick={onReset}>
            {resetLabel}
          </Button>
          <Button size="sm" aria-describedby={noteId} onClick={onDownload}>
            Download as GateQuest JSON
          </Button>
        </div>
      </div>
      <p id={noteId} className="max-w-measure text-meta-sm text-graphite">
        The download is a GateQuest file for this workshop. It is not a
        CircuitVerse .cv file.
      </p>
      <output className="block text-meta text-ink">{message}</output>
    </div>
  );
}
