"use client";

import type { ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import type { HintProgress } from "@/lib/hints";

interface HintsPanelProps {
  progress: HintProgress;
  /** The worked solution is on the board right now. */
  solutionOnBoard: boolean;
  onReveal: () => void;
  onShowSolution: () => void;
  onLoadSolution: () => void;
}

/**
 * The mission's hints, one at a time and gentlest first. The last hint is the whole
 * answer, so it waits behind its own button and can be loaded onto the board as one
 * undoable step.
 */
export function HintsPanel({
  progress,
  solutionOnBoard,
  onReveal,
  onShowSolution,
  onLoadSolution,
}: HintsPanelProps): ReactElement {
  const { shown, next, solution, solutionShown } = progress;

  return (
    <Panel title="Hints" bodyClassName="space-y-4">
      {shown.length === 0 && !solutionShown ? (
        <p className="text-meta text-graphite">
          Stuck? Hints start gentle and get more specific. The last one is the
          worked solution.
        </p>
      ) : null}

      <ol aria-live="polite" className="space-y-3">
        {shown.map((hint, index) => (
          <li key={hint} className="flex gap-2.5">
            <span
              aria-hidden="true"
              className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-chip border border-rule text-meta-sm font-semibold text-graphite"
            >
              {index + 1}
            </span>
            <p className="min-w-0 text-ink">
              <span className="sr-only">Hint {index + 1}: </span>
              {hint}
            </p>
          </li>
        ))}
        {solutionShown && solution ? (
          <li className="rounded-control border border-rule bg-tray p-3">
            <p className="text-meta font-medium text-ink">Worked solution</p>
            <p className="mt-1 text-ink">{solution}</p>
          </li>
        ) : null}
      </ol>

      {next === "hint" ? (
        <Button onClick={onReveal}>
          {shown.length === 0 ? "Show a hint" : "Show the next hint"}
        </Button>
      ) : null}

      {next === "solution" ? (
        <div className="rounded-control border border-caution-ink/35 bg-caution/10 p-3">
          <p className="text-meta text-ink">
            The next hint is the worked solution. It shows the whole circuit, so
            try the cases once more first if you like.
          </p>
          <Button className="mt-3" onClick={onShowSolution}>
            Show the worked solution
          </Button>
        </div>
      ) : null}

      {solutionShown ? (
        solutionOnBoard ? (
          <p className="text-meta text-graphite">
            The solution is on the board. Run all cases to watch it work, or
            undo to bring your own circuit back.
          </p>
        ) : (
          <div className="space-y-2">
            <Button onClick={onLoadSolution}>
              Load the solution onto the board
            </Button>
            <p className="text-meta-sm text-graphite">
              This replaces your board in one step. Undo puts your circuit back.
            </p>
          </div>
        )
      ) : null}
    </Panel>
  );
}
