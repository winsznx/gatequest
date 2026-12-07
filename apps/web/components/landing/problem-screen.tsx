import type { ReactElement } from "react";
import { HEADLINE_XL, LEAD, Screen } from "./screen";

const ISSUE_URL = "https://github.com/CircuitVerse/CircuitVerse/issues/6553";

/** The same two-gate circuit, drawn as far as `drawn` (0 to 1) of its strokes. */
function Redraw({
  drawn,
  label,
}: {
  drawn: number;
  label: string;
}): ReactElement {
  const dash = 260;
  const offset = dash * (1 - drawn);
  return (
    <figure className="flex flex-col items-center gap-2">
      <svg
        viewBox="0 0 132 72"
        className="w-[clamp(3.75rem,13vw,9rem)] overflow-visible"
        aria-hidden="true"
      >
        <g
          className="fill-none stroke-ink"
          strokeWidth={2}
          strokeLinejoin="round"
          strokeLinecap="round"
          strokeDasharray={dash}
          strokeDashoffset={offset}
        >
          <path d="M2 14H16M2 30H16M16 4H34A18 18 0 0 1 34 40H16Z" />
          <circle cx={56} cy={22} r={3.5} />
          <path d="M60 22H70V36M70 36H76M70 52H76M76 30H92A18 18 0 0 1 92 66H76Z" />
          <circle cx={114} cy={48} r={3.5} />
          <path d="M118 48H130" />
        </g>
      </svg>
      <figcaption className="text-meta text-graphite">{label}</figcaption>
    </figure>
  );
}

/** Screen 2, the only dark one. Very large centred type over one file and three redraws. */
export function ProblemScreen(): ReactElement {
  return (
    <Screen labelledBy="problem-heading" dark>
      <div className="mx-auto flex max-w-5xl flex-col items-center text-center">
        <h2 id="problem-heading" className={HEADLINE_XL}>
          A circuit you finish in class stays stuck in its file.
        </h2>
        <p
          className={`${LEAD} mt-[clamp(0.75rem,2.4svh,1.75rem)] max-w-[32em]`}
        >
          To use it again you download it, import it again, or wire it from
          scratch.
        </p>
        <div
          className="mt-[clamp(1.5rem,6svh,4rem)] flex flex-wrap items-end justify-center gap-x-[clamp(0.75rem,3.5vw,3.5rem)] gap-y-4"
          role="img"
          aria-label="One saved circuit file, and the same two gates drawn again three times"
        >
          <div className="flex flex-col items-center gap-2">
            <div className="relative flex h-[clamp(4.5rem,13svh,8rem)] w-[clamp(3.5rem,10svh,6.5rem)] flex-col justify-end rounded-control border border-rule bg-paper p-2 text-left [clip-path:polygon(0_0,72%_0,100%_22%,100%_100%,0_100%)]">
              <span className="absolute top-0 right-0 size-[28%] rounded-bl-chip border-b border-l border-rule bg-tray" />
              <span className="font-mono text-meta-sm text-ink">adder.cv</span>
            </div>
            <span className="text-meta text-graphite">Saved in class</span>
          </div>
          <Redraw drawn={1} label="Wired again" />
          <Redraw drawn={0.62} label="And again" />
          <Redraw drawn={0.28} label="And again" />
        </div>
        <a
          href={ISSUE_URL}
          target="_blank"
          rel="noreferrer"
          className="mt-[clamp(1.25rem,4svh,3rem)] text-meta text-graphite underline decoration-rule underline-offset-4 hover:text-ink"
        >
          Source: CircuitVerse issue 6553
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      </div>
    </Screen>
  );
}
