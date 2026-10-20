"use client";

import type { ReactElement } from "react";
import { Button } from "@/components/ui/button";
import type { ChainRun } from "@/lib/mission-machine";

/**
 * Says, next to the machine, that X Layer drives it now instead of the draft on the board, and
 * puts the draft back. The board keeps the learner's draft throughout. The source label sits on
 * the machine's own X Layer readout and in the strip, so the bar does not repeat it.
 */
export function ChainRunBar({
  run,
  onStop,
  onShow,
}: {
  run: ChainRun;
  onStop: () => void;
  /** Called with the bar's button as it mounts, to bring the machine into view and focus it. */
  onShow: (button: HTMLButtonElement) => void;
}): ReactElement {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-control border border-signal-hi-ink/30 bg-signal-hi/8 px-3 py-2">
      <p className="min-w-0 text-meta text-ink">
        The machine runs on {run.sentence}. Each switch you flip asks X Layer to
        evaluate it. Your board keeps your draft.
      </p>
      <Button
        ref={(button) => {
          if (button !== null) onShow(button);
        }}
        size="sm"
        onClick={onStop}
      >
        Back to your draft
      </Button>
    </div>
  );
}
