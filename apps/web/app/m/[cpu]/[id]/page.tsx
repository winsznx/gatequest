import { CURATED_MODULES, CURATED_REGISTRY } from "@gatequest/content";
import type { Address } from "@gatequest/tapeout";
import type { Metadata } from "next";
import Link from "next/link";
import { type ReactElement, Suspense } from "react";
import {
  CircuitPage,
  type CuratedSummary,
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
        author: module.author?.address ?? null,
      },
    ]),
  );

export async function generateMetadata({
  params,
}: {
  params: CircuitParams;
}): Promise<Metadata> {
  const { cpu, id } = await params;
  const target = parseTarget(cpu, id);
  if (!target.ok) return { title: "Circuit link not recognized" };
  const curated = CURATED_BY_KEY.get(circuitKey(target.cpu, target.id));
  return {
    title: curated
      ? curatedModuleLabel(curated)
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
      curatedIndex={CURATED_INDEX}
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
