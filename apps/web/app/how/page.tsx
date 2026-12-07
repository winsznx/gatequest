import type { Metadata } from "next";
import Link from "next/link";
import type { ReactElement, ReactNode } from "react";
import { ButtonLink } from "@/components/ui/button-link";
import {
  SourceLabel,
  type SourceLabelKind,
} from "@/components/ui/source-label";

export const metadata: Metadata = {
  title: "How it works",
  description:
    "What you do in GateQuest, how each result is labelled, and where X Layer comes in.",
};

const STEPS: readonly { title: string; body: string }[] = [
  {
    title: "Wire a machine",
    body: "Each mission is a small machine that does nothing until you wire its logic from NAND gates. Flip its sensors and it reacts at once, worked out in your browser.",
  },
  {
    title: "Check it against a published circuit",
    body: "Ask X Layer to run a circuit someone already published with the same inputs. Its answer sits next to yours, with the block it ran at.",
  },
  {
    title: "Build with other people's circuits",
    body: "In the later missions your parts tray holds circuits other people published. Your machine uses them by reference, and you can publish it as a new circuit that anyone can run.",
  },
];

const SOURCES: readonly { source: SourceLabelKind; body: string }[] = [
  {
    source: "LOCAL_DRAFT",
    body: "Your own circuit, computed in this browser. Instant, private, and not on any chain.",
  },
  {
    source: "CHAIN_REFERENCE",
    body: "The answer an X Layer RPC returned when it ran a published circuit for the inputs on screen.",
  },
  {
    source: "CHAIN_PARENT_REF_VERIFIED",
    body: "A published parent circuit that calls another author's circuit through REF. GateQuest read its netlist back and ran it on X Layer before showing this label.",
  },
];

function Section({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}): ReactElement {
  return (
    <section
      aria-labelledby={`${id}-title`}
      className="mt-12 border-t border-rule pt-10"
    >
      <h2 id={`${id}-title`} className="text-h2">
        {title}
      </h2>
      {children}
    </section>
  );
}

/** A parent circuit holding two REFs to circuits that two other authors published. */
function RefDiagram(): ReactElement {
  return (
    <figure className="mt-6 max-w-2xl">
      <svg
        viewBox="0 0 560 200"
        role="img"
        aria-labelledby="ref-diagram-title"
        className="w-full text-ink"
      >
        <title id="ref-diagram-title">
          A parent circuit with inputs A and B. Inside it, one REF points to an
          XOR published by one author and another REF points to an AND published
          by a second author. Their outputs are the parent's Sum and Carry.
        </title>
        <rect
          x="120"
          y="12"
          width="320"
          height="176"
          rx="12"
          className="fill-paper stroke-current"
          strokeWidth="1.5"
        />
        <text x="136" y="36" className="fill-graphite text-[12px]">
          Your parent circuit
        </text>
        {[
          { y: 58, name: "XOR", owner: "author 1" },
          { y: 118, name: "AND", owner: "author 2" },
        ].map((chip) => (
          <g key={chip.name}>
            {[0, 1, 2].map((leg) => (
              <rect
                key={leg}
                x={236 + leg * 28}
                y={chip.y - 6}
                width="6"
                height="6"
                className="fill-steel-deep"
              />
            ))}
            <rect
              x="224"
              y={chip.y}
              width="112"
              height="40"
              rx="4"
              className="fill-ink"
            />
            <text
              x="236"
              y={chip.y + 18}
              className="fill-bench text-[13px] font-semibold"
            >
              {chip.name}
            </text>
            <text
              x="236"
              y={chip.y + 32}
              className="fill-bench font-mono text-[10px]"
            >
              REF, {chip.owner}
            </text>
          </g>
        ))}
        {[
          { label: "A", y: 78 },
          { label: "B", y: 138 },
        ].map((input) => (
          <g key={input.label}>
            <text x="28" y={input.y + 4} className="fill-ink text-[13px]">
              {input.label}
            </text>
            <line
              x1="44"
              y1={input.y}
              x2="224"
              y2={input.y}
              className="stroke-signal-hi"
              strokeWidth="2"
            />
          </g>
        ))}
        <path
          d="M 180 78 V 148 H 224 M 180 138 V 88 H 224"
          fill="none"
          className="stroke-signal-hi"
          strokeWidth="2"
        />
        {[
          { label: "Sum", y: 78 },
          { label: "Carry", y: 138 },
        ].map((output) => (
          <g key={output.label}>
            <line
              x1="336"
              y1={output.y}
              x2="490"
              y2={output.y}
              className="stroke-signal-lo"
              strokeWidth="2"
            />
            <text x="498" y={output.y + 4} className="fill-ink text-[13px]">
              {output.label}
            </text>
          </g>
        ))}
      </svg>
      <figcaption className="mt-2 max-w-measure text-meta text-graphite">
        Mission 4, the two-author adder: the parent holds no gates of its own,
        only two references to circuits that already live on X Layer.
      </figcaption>
    </figure>
  );
}

export default function HowPage(): ReactElement {
  return (
    <div className="page-width py-10 md:py-14">
      <header className="max-w-measure">
        <h1 className="text-h1 md:text-h1-lg">How it works</h1>
        <p className="mt-4 text-graphite">
          You wire logic that makes a machine move, then reuse circuits other
          people published instead of rebuilding them. Every result on screen
          says where it was computed.
        </p>
        <div className="mt-6 flex flex-wrap gap-2">
          <ButtonLink href="/play/loading-gate" variant="primary">
            Start the first mission
          </ButtonLink>
          <ButtonLink href="/teach">Set up a class</ButtonLink>
        </div>
      </header>

      <Section id="steps" title="What you do">
        <ol className="mt-6 grid gap-4 md:grid-cols-3">
          {STEPS.map((step, index) => (
            <li
              key={step.title}
              className="rounded-panel border border-rule bg-paper p-5"
            >
              <span className="flex size-7 items-center justify-center rounded-chip bg-signal-hi-ink text-meta font-semibold text-on-signal">
                {index + 1}
              </span>
              <h3 className="mt-3 text-h3">{step.title}</h3>
              <p className="mt-1 text-meta text-graphite">{step.body}</p>
            </li>
          ))}
        </ol>
      </Section>

      <Section id="labels" title="Three kinds of result">
        <p className="mt-3 max-w-measure text-graphite">
          A machine moves for exactly the value its label names. A local result
          is never dressed up as an X Layer one, and when a read fails the
          screen says so instead of showing the local value in its place.
        </p>
        <dl className="mt-6 max-w-3xl divide-y divide-rule border-y border-rule">
          {SOURCES.map((entry) => (
            <div
              key={entry.source}
              className="grid gap-2 py-4 sm:grid-cols-[16rem_1fr] sm:gap-6"
            >
              <dt>
                <SourceLabel source={entry.source} />
              </dt>
              <dd className="text-graphite">{entry.body}</dd>
            </div>
          ))}
        </dl>
      </Section>

      <Section id="xlayer" title="Where X Layer comes in">
        <div className="mt-3 max-w-measure space-y-3 text-graphite">
          <p>
            You do not need a blockchain to learn Boolean logic, and every
            mission works without one. X Layer adds three things a local
            simulator cannot.
          </p>
          <ul className="list-disc space-y-2 pl-5">
            <li>
              <span className="text-ink">Circuits anyone can run.</span> A
              circuit published with TapeOut has an address and an id, and
              anyone can ask X Layer to evaluate it, without a copy of the file.
            </li>
            <li>
              <span className="text-ink">Reuse by reference.</span> A new
              circuit can call a published one through REF, so a classmate's
              module becomes a working part of your machine without redrawing
              its gates.
            </li>
            <li>
              <span className="text-ink">Public credit.</span> Each module is
              credited to the address that published it and the processor it
              lives on, both readable by anyone.
            </li>
          </ul>
          <RefDiagram />
        </div>
      </Section>

      <Section id="architecture" title="Under the hood">
        <ul className="mt-4 max-w-measure list-disc space-y-2 pl-5 text-graphite">
          <li>
            Your circuits are evaluated in the browser and tested against an
            independent Boolean oracle. GateQuest's TapeOut netlist evaluator
            matched X Layer's own eval on all 3,163 published truth tables it
            was compared with.
          </li>
          <li>
            X Layer results come straight from public RPC endpoints, with every
            row of a table read at one block so they belong together.
          </li>
          <li>
            Publishing compiles your machine to a TapeOut netlist, quotes the
            live fee, dry-runs the transaction, and asks your own wallet to
            sign. Afterwards GateQuest reads the circuit back and runs it before
            calling it published.
          </li>
          <li>
            There is no GateQuest account or database. Drafts, classes and
            progress codes stay in your browser.
          </li>
        </ul>
        <p className="mt-6 max-w-measure text-graphite">
          The addresses, the modules GateQuest uses and a live latency check are
          on the{" "}
          <Link
            href="/proof"
            className="text-signal-hi-ink underline underline-offset-4"
          >
            proof page
          </Link>
          . Browse every module in the{" "}
          <Link
            href="/modules"
            className="text-signal-hi-ink underline underline-offset-4"
          >
            module library
          </Link>
          .
        </p>
      </Section>
    </div>
  );
}
