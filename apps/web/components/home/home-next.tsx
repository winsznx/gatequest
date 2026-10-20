import { CURATED_REGISTRY } from "@gatequest/content";
import Link from "next/link";
import { Fragment, type ReactElement, type ReactNode } from "react";
import { formatBlock } from "@/components/machine/format";
import { TextLink } from "@/components/modules/chain-values";
import { ButtonLink } from "@/components/ui/button-link";
import {
  SourceLabel,
  type SourceLabelKind,
} from "@/components/ui/source-label";
import { SEEDED_MISSIONS } from "@/lib/seeded-missions";

interface Path {
  href: string;
  title: string;
  summary: string;
}

const PATHS: readonly Path[] = [
  {
    href: "/play/loading-gate",
    title: "Wire your own gate",
    summary:
      "Build the loading gate's rule from NAND gates and test all four cases.",
  },
  {
    href: "/play/press",
    title: "Reuse someone else's module",
    summary:
      "Run a stamping press on an AND module someone published, used twice.",
  },
  {
    href: "/import",
    title: "Bring a CircuitVerse file",
    summary: "Import a .cv file and run its circuit on a machine.",
  },
];

interface Source {
  kind: SourceLabelKind;
  explanation: ReactNode;
}

const PREPUBLISHED: Source = {
  kind: "CHAIN_PARENT_REF_VERIFIED",
  explanation:
    "Returned by eval on a parent circuit that GateQuest read back from X Layer and found to REF modules other authors taped out. The prepublished demo compositions in the missions run this way.",
};

const BASE_SOURCES: readonly Source[] = [
  {
    kind: "LOCAL_DRAFT",
    explanation:
      "Computed in this browser from your own wiring. An empty logic bay has no wiring, so the gate gets no signal.",
  },
  {
    kind: "LOCAL_REF_PREVIEW",
    explanation: (
      <>
        Computed in this browser from the installed module's truth table, so it
        answers the moment you flip a sensor. GateQuest read the tray modules'
        tables from X Layer at block{" "}
        <span className="font-mono">
          {formatBlock(BigInt(CURATED_REGISTRY.pinnedAtBlock))}
        </span>
        . For a circuit a link names, this browser works the table out from the
        netlist it reads from X Layer, without asking eval.
      </>
    ),
  },
  {
    kind: "CHAIN_REFERENCE",
    explanation:
      "Returned by eval on the published circuit itself. Your browser sends the call straight to a public X Layer RPC, and the answer names the block it ran at.",
  },
];

const SOURCES: readonly Source[] =
  SEEDED_MISSIONS.length > 0 ? [...BASE_SOURCES, PREPUBLISHED] : BASE_SOURCES;

/** "the Stamping press and Two authors, one adder missions", each title linked. */
function SeededMissionLinks(): ReactElement {
  const last = SEEDED_MISSIONS.length - 1;
  return (
    <>
      the{" "}
      {SEEDED_MISSIONS.map((mission, index) => (
        <Fragment key={mission.missionId}>
          {index === 0 ? null : index === last ? " and " : ", "}
          <TextLink href={`/play/${mission.missionId}`}>
            {mission.title}
          </TextLink>
        </Fragment>
      ))}{" "}
      {SEEDED_MISSIONS.length === 1 ? "mission" : "missions"}
    </>
  );
}

function Paths(): ReactElement {
  return (
    <section aria-labelledby="home-paths-title">
      <h2 id="home-paths-title" className="text-h2 text-ink">
        Keep going
      </h2>
      <ul className="mt-4 border-t border-rule">
        {PATHS.map((path) => (
          <li key={path.href} className="border-b border-rule">
            <Link
              href={path.href}
              className="group block rounded-control py-4 pr-2"
            >
              <span className="block text-h3 text-ink underline decoration-transparent underline-offset-4 transition-colors duration-150 group-hover:decoration-signal-hi-ink">
                {path.title}
              </span>
              <span className="mt-1 block max-w-measure text-graphite">
                {path.summary}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function WhatRunsWhere(): ReactElement {
  return (
    <section aria-labelledby="home-sources-title">
      <h2 id="home-sources-title" className="text-h2 text-ink">
        What runs where
      </h2>
      <dl className="mt-4 space-y-4">
        {SOURCES.map((source) => (
          <div key={source.kind}>
            <dt>
              <SourceLabel source={source.kind} />
            </dt>
            <dd className="mt-1.5 max-w-measure text-graphite">
              {source.explanation}
            </dd>
          </div>
        ))}
      </dl>
      <div className="mt-6 max-w-measure space-y-3 text-graphite">
        <p>
          Until X Layer answers, the gate runs on the local preview and the
          readout says it is waiting. If the read fails, the readout says what
          failed, and no local value takes its place.
        </p>
        {SEEDED_MISSIONS.length > 0 ? (
          <p>
            The GateQuest team published parent circuits on X Layer for{" "}
            <SeededMissionLinks />. Run them there without a wallet. GateQuest
            reads each one back from X Layer and checks it first, and labels it
            a prepublished demo composition.
          </p>
        ) : (
          <p>
            GateQuest has not published a parent circuit of its own yet, so no
            result here is labelled as composed on X Layer.
          </p>
        )}
        <p className="max-w-measure text-meta">
          Circuits are taped out with TapeOut on X Layer. GateQuest is not
          affiliated with OKX, X Layer or TapeOut.
        </p>
      </div>
      <ButtonLink href="/proof" className="mt-6">
        See how to check every read
      </ButtonLink>
    </section>
  );
}

/** Below the machine: where to go next, and which result comes from where. */
export function HomeNext(): ReactElement {
  return (
    <div className="border-t border-rule">
      <div className="page-width grid gap-12 py-12 md:py-16 lg:grid-cols-2 lg:gap-16">
        <Paths />
        <WhatRunsWhere />
      </div>
    </div>
  );
}
