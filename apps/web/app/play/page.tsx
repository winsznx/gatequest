import { MISSIONS } from "@gatequest/content";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactElement } from "react";
import { ButtonLink } from "@/components/ui/button-link";

export const metadata: Metadata = {
  title: "Play",
  description:
    "Machines to wire from NAND gates and modules other people published, and a free play board for circuits you import.",
};

export default function PlayIndexPage(): ReactElement {
  return (
    <div className="page-width py-12 md:py-16">
      <div className="max-w-measure">
        <h1 className="text-h1 md:text-h1-lg">Play</h1>
        <p className="mt-4 text-graphite">
          Each mission is a machine that does nothing until you wire its logic.
          Your circuit runs in this browser. The first three missions can also
          be compared with circuits already published on X Layer, the third one
          adds memory, and the last two are built from modules other people
          published there.
        </p>
      </div>
      <ol className="mt-10 grid max-w-4xl gap-4 md:grid-cols-2">
        {MISSIONS.map((mission) => (
          <li key={mission.id}>
            <Link
              href={`/play/${mission.id}`}
              className="flex h-full flex-col gap-2 rounded-panel border border-rule bg-paper p-5 transition-colors duration-150 hover:border-graphite"
            >
              <span className="flex size-7 items-center justify-center rounded-chip bg-signal-hi-ink text-meta font-semibold text-on-signal">
                {mission.order}
              </span>
              <span className="text-h3 text-ink">{mission.title}</span>
              <span className="text-meta text-graphite">{mission.summary}</span>
            </Link>
          </li>
        ))}
      </ol>
      <div className="mt-10 max-w-measure space-y-3">
        <h2 className="text-h3">Free play</h2>
        <p className="text-graphite">
          Import a circuit from a CircuitVerse file and run it on a signal
          board, one switch per input and one lamp per output.
        </p>
        <ButtonLink href="/play/free">Open free play</ButtonLink>
      </div>
    </div>
  );
}
