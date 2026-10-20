import {
  CURATED_MODULES,
  CURATED_REGISTRY,
  GATEQUEST_PROCESSOR_NAME,
  MISSIONS,
  SEEDED_COMPOSITIONS,
} from "@gatequest/content";
import type { Address } from "@gatequest/tapeout";
import type { Metadata } from "next";
import Link from "next/link";
import { type ReactElement, Suspense } from "react";
import {
  CircuitPage,
  type CuratedSummary,
  type SeededSummary,
} from "@/components/modules/circuit-page";
import {
  circuitKey,
  parseCircuitId,
  parseProcessorAddress,
} from "@/components/modules/circuit-target";
import { ButtonLink } from "@/components/ui/button-link";
import { truncateMiddle } from "@/components/ui/format-hex";
import { Notice } from "@/components/ui/notice";
import { curatedModuleLabel } from "@/lib/module-machine";

type CircuitParams = PageProps<"/m/[cpu]/[id]">["params"];

type Target =
  | { ok: true; cpu: Address; id: bigint }
  | { ok: false; problem: string };

function parseTarget(cpuParam: string, idParam: string): Target {
  const cpu = parseProcessorAddress(cpuParam);
  if (!cpu.ok) return { ok: false, problem: cpu.error };
  const id = parseCircuitId(idParam);
  if (!id.ok) return { ok: false, problem: id.error };
  return { ok: true, cpu: cpu.value, id: id.value };
}

const CURATED_BY_KEY = new Map(
  CURATED_MODULES.map((module) => [
    circuitKey(module.cpu, module.circuitId),
    module,
  ]),
);

const CURATED_INDEX: Readonly<Record<string, CuratedSummary>> =
  Object.fromEntries(
    CURATED_MODULES.map((module) => [
      circuitKey(module.cpu, module.circuitId),
      {
        key: module.key,
        label: module.label,
        cpuName: module.cpuName,
      },
    ]),
  );

/**
 * Who taped each pinned circuit out, from its TapedOut log: the curated registry's authors and
 * the parents GateQuest prepublished. The page reads no logs, so only these can earn a parent the
 * cross-author label.
 */
const PINNED_AUTHORS: Readonly<Record<string, Address>> = Object.fromEntries([
  ...CURATED_MODULES.flatMap((module): [string, Address][] =>
    module.author === null
      ? []
      : [[circuitKey(module.cpu, module.circuitId), module.author.address]],
  ),
  ...SEEDED_COMPOSITIONS.map((parent): [string, Address] => [
    circuitKey(parent.cpu, parent.circuitId),
    parent.author,
  ]),
]);

/** The prepublished demo compositions by circuitKey, with the mission each one is for. */
const SEEDED_BY_KEY: ReadonlyMap<string, SeededSummary> = new Map(
  SEEDED_COMPOSITIONS.flatMap((parent): [string, SeededSummary][] => {
    const mission = MISSIONS.find(
      (candidate) => candidate.seeded?.compositionKey === parent.key,
    );
    return mission === undefined
      ? []
      : [
          [
            circuitKey(parent.cpu, parent.circuitId),
            {
              missionId: mission.id,
              missionTitle: mission.title,
              processorName: GATEQUEST_PROCESSOR_NAME,
            },
          ],
        ];
  }),
);

export async function generateMetadata({
  params,
}: {
  params: CircuitParams;
}): Promise<Metadata> {
  const { cpu, id } = await params;
  const target = parseTarget(cpu, id);
  if (!target.ok) return { title: "Circuit link not recognized" };
  const key = circuitKey(target.cpu, target.id);
  const curated = CURATED_BY_KEY.get(key);
  const seeded = SEEDED_BY_KEY.get(key);
  return {
    title: curated
      ? curatedModuleLabel(curated)
      : seeded
        ? `Prepublished demo composition #${target.id} on ${seeded.processorName}`
        : `Circuit #${target.id} on ${truncateMiddle(target.cpu)}`,
    description:
      "A TapeOut circuit read live from X Layer: its netlist, its checks and its truth table.",
  };
}

async function CircuitFromParams({
  params,
}: {
  params: CircuitParams;
}): Promise<ReactElement> {
  const { cpu, id } = await params;
  const target = parseTarget(cpu, id);
  if (!target.ok) {
    return (
      <div className="mt-6 max-w-measure">
        <h1 className="text-h1 md:text-h1-lg">
          This link does not name a circuit
        </h1>
        <div className="mt-6">
          <Notice
            tone="fault"
            title={target.problem}
            action={
              <ButtonLink href="/modules#open-circuit" size="sm">
                Open a circuit by address
              </ButtonLink>
            }
          >
            A circuit page lives at /m/ followed by a processor address and a
            circuit id, such as{" "}
            <span className="break-all font-mono text-ink">
              /m/0x839bdD6fa7A66416A609A735e11DE5411B98574e/1
            </span>
            .
          </Notice>
        </div>
      </div>
    );
  }
  const key = circuitKey(target.cpu, target.id);
  return (
    <CircuitPage
      key={key}
      cpu={target.cpu}
      id={target.id.toString()}
      curated={CURATED_BY_KEY.get(key) ?? null}
      seeded={SEEDED_BY_KEY.get(key) ?? null}
      author={PINNED_AUTHORS[key] ?? null}
      curatedIndex={CURATED_INDEX}
      pinnedAuthors={PINNED_AUTHORS}
      evidence={CURATED_REGISTRY.evidence}
    />
  );
}

function CircuitFallback(): ReactElement {
  return (
    <div className="mt-6" aria-busy="true">
      <div className="h-10 w-64 max-w-full rounded-control bg-tray md:h-14" />
      <p className="mt-4 text-graphite">Opening the circuit page</p>
    </div>
  );
}

export default function CircuitRoute({
  params,
}: PageProps<"/m/[cpu]/[id]">): ReactElement {
  return (
    <div className="page-width py-10 md:py-14">
      <nav aria-label="Breadcrumb" className="text-meta text-graphite">
        <Link
          href="/modules"
          className="rounded-chip underline decoration-graphite/50 underline-offset-2 hover:text-ink hover:decoration-current"
        >
          Modules
        </Link>
      </nav>
      <Suspense fallback={<CircuitFallback />}>
        <CircuitFromParams params={params} />
      </Suspense>
    </div>
  );
}
