import { CURATED_REGISTRY, getModule } from "@gatequest/content";
import { X_LAYER } from "@gatequest/tapeout";
import type { Metadata } from "next";
import type { ReactElement, ReactNode } from "react";
import { formatBlock } from "@/components/machine/format";
import { TextLink } from "@/components/modules/chain-values";
import { circuitPath } from "@/components/modules/circuit-target";
import { ContractList } from "@/components/proof/contract-list";
import { CuratedModuleList } from "@/components/proof/curated-module-list";
import {
  DEPLOYMENT_READ,
  TAPEOUT_CONTRACTS,
} from "@/components/proof/deployment";
import { MeasureLatency } from "@/components/proof/measure-latency";
import { SourceLegend } from "@/components/proof/source-legend";
import { HexValue } from "@/components/ui/hex-value";
import { joinWords } from "@/lib/hints";
import { curatedModuleLabel } from "@/lib/module-machine";
import { rpcHost } from "@/lib/rpc-host";
import { SEEDED_MISSIONS } from "@/lib/seeded-missions";

export const metadata: Metadata = {
  title: "Proof",
  description:
    "What GateQuest computes in your browser, what it reads from X Layer, and the evidence behind each claim.",
};

const SECTIONS = [
  { id: "measure", title: "Measure from your browser" },
  { id: "sources", title: "What runs where" },
  { id: "modules", title: "Modules GateQuest uses" },
  { id: "contracts", title: "The contracts" },
  { id: "not-claimed", title: "What GateQuest does not claim" },
  { id: "affiliation", title: "Not affiliated" },
] as const;

type SectionId = (typeof SECTIONS)[number]["id"];

function Section({
  id,
  intro,
  children,
}: {
  id: SectionId;
  intro?: ReactNode;
  children: ReactNode;
}): ReactElement {
  const title = SECTIONS.find((section) => section.id === id)?.title ?? id;
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className="mt-12 scroll-mt-6 border-t border-rule pt-10"
    >
      <h2 id={`${id}-title`} className="text-h2">
        {title}
      </h2>
      {intro ? (
        <div className="mt-3 max-w-measure space-y-3 text-graphite">
          {intro}
        </div>
      ) : null}
      <div className="mt-6">{children}</div>
    </section>
  );
}

export default function ProofPage(): ReactElement {
  const xor = getModule("xor-tapeout-1");
  const traceChild = getModule("trace-243-1");
  const traceParent = getModule("trace-243-2");
  const hosts = X_LAYER.rpcUrls.map(rpcHost);
  const seedAuthors = [
    ...new Map(
      SEEDED_MISSIONS.map((mission) => [
        mission.author.toLowerCase(),
        mission.author,
      ]),
    ).values(),
  ];

  return (
    <div className="page-width py-10 md:py-14">
      <header className="max-w-measure">
        <h1 className="text-h1 md:text-h1-lg">Proof</h1>
        <p className="mt-4 text-graphite">
          What GateQuest computes in your browser, what it reads from X Layer,
          and the evidence behind each claim. A value labelled X Layer on this
          site was returned by an X Layer RPC for the inputs on screen. Nothing
          else gets that label.
        </p>
      </header>

      <nav aria-label="On this page" className="mt-8">
        <ul className="flex flex-wrap gap-x-6 gap-y-2 text-control">
          {SECTIONS.map((section) => (
            <li key={section.id}>
              <a
                href={`#${section.id}`}
                className="rounded-chip text-graphite underline decoration-graphite/40 underline-offset-4 hover:text-ink hover:decoration-current"
              >
                {section.title}
              </a>
            </li>
          ))}
        </ul>
      </nav>

      <Section
        id="measure"
        intro={
          <>
            <p>
              Press the button to read {curatedModuleLabel(xor)} three times
              with different inputs, one after another, straight from this
              browser. Each answer shows the block it ran at and which RPC
              endpoint answered.
            </p>
            <p>
              The Answered in column is the time from the request to the answer,
              measured in this browser, including any endpoint that gave no
              answer first. The eth_call column is how long the answering
              endpoint took, including any pause before a retry it asked for.
              Nothing is stored.
            </p>
          </>
        }
      >
        <MeasureLatency
          target={{
            cpu: xor.cpu,
            circuitId: xor.circuitId,
            name: curatedModuleLabel(xor),
            inputNames: xor.inputNames,
            outputNames: xor.outputNames,
            pinnedTable: xor.truthTable,
          }}
        />
      </Section>

      <Section
        id="sources"
        intro={
          <>
            <p>
              Every result on this site carries one of these labels, and a
              machine on screen moves for the same value its label describes.
            </p>
            <p>
              Your browser calls public X Layer RPC endpoints directly:{" "}
              <span className="font-mono text-ink">{hosts[0]}</span> first, then{" "}
              <span className="font-mono text-ink">
                {hosts.slice(1).join(", ")}
              </span>{" "}
              if it does not answer. No GateQuest server sits in between, and an
              endpoint's answers are used only after it reports chain{" "}
              {X_LAYER.chainId}.
            </p>
          </>
        }
      >
        <SourceLegend />
      </Section>

      <Section
        id="modules"
        intro={
          <p>
            The published circuits GateQuest hands out as parts. They are
            credited to the address that taped each one out and the processor it
            lives on. Open one to compare a live read with what was pinned.
          </p>
        }
      >
        <CuratedModuleList registry={CURATED_REGISTRY} />
      </Section>

      <Section
        id="contracts"
        intro={
          <p>
            TapeOut runs on X Layer as upgradeable contracts. GateQuest reads
            them and holds no role in them.
          </p>
        }
      >
        <ContractList contracts={TAPEOUT_CONTRACTS} />
        <ul className="mt-6 max-w-measure list-disc space-y-3 pl-5 text-graphite marker:text-graphite">
          <li>
            The factory is not sealed: isSealed() returned false. Until it is,
            any 3 of the Safe's 5 owners can replace the code of every processor
            at once, change the fees, or upgrade the factory itself.
          </li>
          <li>TapeOut describes these contracts as unaudited.</li>
          <li>
            The source of the three implementations is verified on OKLink.
            Recompiling it with solc 0.8.24 reproduced the deployed executable
            bytecode, with only the metadata hashes differing.
          </li>
          <li>
            Because processors are upgradeable, a module's answers can change
            after GateQuest pinned them. That is why every module page reads the
            live truth table next to the pinned one.
          </li>
          <li>
            These addresses and settings were read at block{" "}
            <span className="font-mono text-ink">
              {formatBlock(BigInt(DEPLOYMENT_READ.block))}
            </span>{" "}
            on {DEPLOYMENT_READ.date}. Before every publish, GateQuest compares
            them with the live deployment and stops if they differ, then checks
            them again at the block the tape-out landed in.
          </li>
        </ul>
      </Section>

      <Section id="not-claimed">
        <ul className="max-w-measure list-disc space-y-3 pl-5 text-graphite marker:text-graphite">
          {SEEDED_MISSIONS.length > 0 ? (
            <li>
              {SEEDED_MISSIONS.length === 1
                ? "The parent circuit prepublished for the"
                : "The parent circuits prepublished for the"}{" "}
              {joinWords(SEEDED_MISSIONS.map((mission) => mission.title))}{" "}
              {SEEDED_MISSIONS.length === 1 ? "mission was" : "missions were"}{" "}
              taped out by the GateQuest team from{" "}
              {seedAuthors.map((author, index) => (
                <span key={author}>
                  {index === 0 ? null : ", "}
                  <HexValue
                    value={author}
                    label="address that prepublished them"
                    copy={false}
                  />
                </span>
              ))}
              , not by learners. Each runs as a prepublished demo composition
              only after GateQuest reads it back from X Layer and checks its REF
              records.
            </li>
          ) : (
            <li>GateQuest has not published a parent circuit yet.</li>
          )}
          <li>
            A result is labelled “Your published circuit on X Layer” only for a
            circuit you taped out from your own wallet, after X Layer evaluated
            every row of it the same as your local preview.
          </li>
          <li>
            Composing circuits through REF on X Layer did not start here.
            Cross-author compositions already exist:{" "}
            <TextLink
              href={circuitPath(traceParent.cpu, traceParent.circuitId)}
            >
              circuit #{traceParent.circuitId} on {traceParent.cpuName}
            </TextLink>{" "}
            uses{" "}
            <TextLink href={circuitPath(traceChild.cpu, traceChild.circuitId)}>
              circuit #{traceChild.circuitId}
            </TextLink>
            . Their TapedOut events name different authors,{" "}
            {traceParent.author ? (
              <HexValue
                value={traceParent.author.address}
                label="author of the parent circuit"
                copy={false}
              />
            ) : (
              "one not located"
            )}{" "}
            and{" "}
            {traceChild.author ? (
              <HexValue
                value={traceChild.author.address}
                label="author of the child circuit"
                copy={false}
              />
            ) : (
              "one not located"
            )}
            .
          </li>
          <li>
            A pinned value is a snapshot from block{" "}
            <span className="font-mono text-ink">
              {formatBlock(BigInt(CURATED_REGISTRY.pinnedAtBlock))}
            </span>
            , not a live answer. Module pages show both and mark any difference.
          </li>
          <li>
            No latency, output or transaction is stored and replayed as proof.
            The numbers under “Measure from your browser” come from your own
            reads, made when you press the button.
          </li>
          <li>
            A result computed in this browser is labelled local, and a failed
            read is never filled in with a local value under an X Layer label.
          </li>
        </ul>
      </Section>

      <Section id="affiliation">
        <p className="max-w-measure text-graphite">
          GateQuest is an independent project. It is not affiliated with or
          endorsed by OKX, X Layer or TapeOut. Their names appear here only to
          say where data comes from.
        </p>
      </Section>
    </div>
  );
}
