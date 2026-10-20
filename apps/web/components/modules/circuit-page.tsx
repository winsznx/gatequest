"use client";

import type { CuratedModule } from "@gatequest/content";
import {
  type Address,
  type CircuitClosure,
  type CircuitInfo,
  type CircuitRef,
  X_LAYER,
} from "@gatequest/tapeout";
import Link from "next/link";
import type { ReactElement } from "react";
import { ModuleChip } from "@/components/machine/module-chip";
import type { ModuleChipData } from "@/components/machine/types";
import { Button } from "@/components/ui/button";
import { ButtonLink } from "@/components/ui/button-link";
import { truncateMiddle } from "@/components/ui/format-hex";
import { Notice } from "@/components/ui/notice";
import type { ChainSource } from "@/lib/machine-state";
import { curatedModuleLabel } from "@/lib/module-machine";
import { isCrossAuthorParent, localTruthTable } from "./circuit-analysis";
import { ChainFactsPanel, PinnedRecordPanel } from "./circuit-facts";
import { circuitKey, loadingGateHref } from "./circuit-target";
import { functionName } from "./module-catalog";
import { ChipTray } from "./module-entry";
import { NetlistPanel } from "./netlist-panel";
import { ReproducePanel } from "./reproduce-panel";
import {
  type LocalTable,
  type PinnedTable,
  TruthTablePanel,
} from "./truth-table-panel";
import {
  canReadTable,
  type ReadStep,
  useCircuitReads,
} from "./use-circuit-reads";

export interface CuratedSummary {
  key: string;
  label: string;
  cpuName: string;
}

/** A parent the GateQuest team prepublished for a mission, as its page names it. */
export interface SeededSummary {
  missionId: string;
  missionTitle: string;
  /** GateQuest's pinned name for its processor. */
  processorName: string;
}

export interface CircuitPageProps {
  cpu: Address;
  /** Decimal circuit id. */
  id: string;
  curated: CuratedModule | null;
  /** Set when this circuit is a mission's prepublished demo composition. */
  seeded: SeededSummary | null;
  /**
   * Who taped this circuit out, from a pinned TapedOut log (the curated registry, or a parent
   * GateQuest prepublished); null when none is pinned, which never earns the cross-author label.
   */
  author: Address | null;
  /** Curated modules by circuitKey: names REF children. */
  curatedIndex: Readonly<Record<string, CuratedSummary>>;
  /**
   * Every author GateQuest pinned, by circuitKey: the curated registry's and the prepublished
   * parents'. A parent earns the cross-author label only when each of its REF children has one
   * here and none is the parent's own, the rule the workshop runs a prepublished parent under.
   */
  pinnedAuthors: Readonly<Record<string, Address>>;
  /** Repo path of the curated registry's raw reads. */
  evidence: string;
}

function pinNames(count: number, prefix: string): string[] {
  return Array.from({ length: count }, (_, pin) => `${prefix} ${pin}`);
}

function localTable(
  closure: ReadStep<CircuitClosure>,
  info: CircuitInfo | null,
): LocalTable {
  if (closure.status === "pending") return { status: "waiting" };
  if (closure.status === "failed") {
    return {
      status: "failed",
      reason: `the netlist could not be read: ${closure.message}`,
    };
  }
  if (info === null || !canReadTable(info)) return { status: "waiting" };
  const computed = localTruthTable(closure.value);
  return computed.ok
    ? { status: "done", rows: computed.value }
    : { status: "failed", reason: computed.reason };
}

function RefusedNotice({ cpu }: { cpu: Address }): ReactElement {
  return (
    <Notice
      tone="fault"
      live
      title="This address is not a TapeOut processor on X Layer."
      action={
        <>
          <ButtonLink href="/modules" size="sm">
            Browse modules
          </ButtonLink>
          <ButtonLink href="/modules#open-circuit" size="sm" variant="quiet">
            Open another circuit
          </ButtonLink>
        </>
      }
    >
      The TapeOut factory at {truncateMiddle(X_LAYER.factory)} does not list{" "}
      <span className="break-all font-mono text-ink">{cpu}</span> as a
      processor: isCPU returned false. GateQuest reads nothing else from a
      contract the factory has not registered. Check the address.
    </Notice>
  );
}

function FailedNotice({
  failure,
  cpu,
  id,
  onRetry,
}: {
  failure: Extract<ReadStep<unknown>, { status: "failed" }>;
  cpu: Address;
  id: string;
  onRetry: () => void;
}): ReactElement {
  if (failure.code === "CIRCUIT_NOT_FOUND") {
    return (
      <Notice
        tone="fault"
        live
        title={`Processor ${truncateMiddle(cpu)} has no circuit #${id}.`}
        action={
          <ButtonLink href="/modules#open-circuit" size="sm">
            Open another circuit
          </ButtonLink>
        }
      >
        Its circuitInfo call reverted, so there is nothing to show. Check the
        circuit id.
      </Notice>
    );
  }
  return (
    <Notice
      tone="fault"
      live
      title="This circuit could not be read from X Layer."
      action={
        failure.retryable ? (
          <Button size="sm" onClick={onRetry}>
            Try again
          </Button>
        ) : undefined
      }
    >
      {failure.message}
    </Notice>
  );
}

/**
 * A published circuit read live from X Layer: what the processor reports, its netlist checked and
 * evaluated in this browser, and its truth table read on chain beside the local and pinned ones.
 */
const LINK =
  "rounded-chip text-signal-hi-ink underline decoration-signal-hi-ink/40 underline-offset-2 hover:decoration-current";

export function CircuitPage({
  cpu,
  id,
  curated,
  seeded,
  author,
  curatedIndex,
  pinnedAuthors,
  evidence,
}: CircuitPageProps): ReactElement {
  const ref: CircuitRef = { cpu, id: BigInt(id) };
  const reads = useCircuitReads(ref);
  const { registration, info, closure, owner, table } = reads;
  const liveInfo = info.status === "done" ? info.value : null;

  const nameOf = (childCpu: Address, childId: bigint): string => {
    const known = curatedIndex[circuitKey(childCpu, childId)];
    return known
      ? `${known.label} #${childId} on ${known.cpuName}`
      : `#${childId} on ${truncateMiddle(childCpu)}`;
  };
  const authorOf = (childCpu: Address, childId: bigint): Address | null =>
    pinnedAuthors[circuitKey(childCpu, childId)] ?? null;

  const pinsMatch =
    curated !== null &&
    liveInfo !== null &&
    curated.nIn === liveInfo.nIn &&
    curated.nOut === liveInfo.nOut;
  const inputNames =
    curated && pinsMatch
      ? curated.inputNames
      : pinNames(liveInfo?.nIn ?? 0, "In");
  const outputNames =
    curated && pinsMatch
      ? curated.outputNames
      : pinNames(liveInfo?.nOut ?? 0, "Out");
  const pinned: PinnedTable | null =
    curated && pinsMatch
      ? {
          rows: curated.truthTable,
          block: curated.pinnedAtBlock,
          date: curated.pinnedOn,
        }
      : null;
  const pinnedProblem =
    curated && liveInfo && !pinsMatch
      ? `The registry pinned ${curated.nIn} inputs and ${curated.nOut} outputs on ${curated.pinnedOn}, but X Layer now reports ${liveInfo.nIn} and ${liveInfo.nOut}.`
      : null;
  const source: ChainSource =
    closure.status === "done" &&
    isCrossAuthorParent(closure.value.root, author, authorOf)
      ? "CHAIN_PARENT_REF_VERIFIED"
      : "CHAIN_REFERENCE";

  const chip: ModuleChipData | null =
    liveInfo || curated
      ? {
          label: curated?.label ?? (seeded ? "Parent" : "Circuit"),
          circuitId: id,
          cpu,
          nIn: liveInfo?.nIn ?? curated?.nIn ?? 0,
          nOut: liveInfo?.nOut ?? curated?.nOut ?? 0,
          ...(curated
            ? { cpuName: curated.cpuName }
            : seeded
              ? { cpuName: seeded.processorName }
              : {}),
        }
      : null;
  const gateHref =
    liveInfo &&
    liveInfo.nIn === 2 &&
    liveInfo.nOut === 1 &&
    liveInfo.nState === 0
      ? loadingGateHref(curated ? { moduleKey: curated.key } : { cpu, id })
      : null;

  const refused = registration.status === "done" && !registration.value;
  const blocking =
    registration.status === "failed"
      ? registration
      : info.status === "failed"
        ? info
        : null;

  return (
    <article aria-labelledby="circuit-title" className="mt-6">
      <header className="grid gap-6 md:grid-cols-[minmax(0,1fr)_15rem] md:items-start">
        <div className="min-w-0 max-w-measure">
          <div className="flex items-start justify-between gap-3">
            <h1 id="circuit-title" className="text-h1 md:text-h1-lg">
              {curated
                ? curatedModuleLabel(curated)
                : seeded
                  ? `Prepublished demo composition #${id}`
                  : `Circuit #${id}`}
            </h1>
            {/* On a phone the chip rides beside the title, so the first screen reaches the X Layer rows. */}
            {chip ? (
              <span className="mt-1 shrink-0 [--chip-scale:8px] sm:hidden">
                <ModuleChip chip={chip} />
              </span>
            ) : null}
          </div>
          <p className="mt-3 text-graphite">
            {curated ? (
              <>
                {functionName(curated.function)}, circuit #{id} on{" "}
                {curated.cpuName}, processor #{curated.cpuIndex}. Read live from
                X Layer below, next to what GateQuest pinned.
              </>
            ) : seeded ? (
              <>
                Circuit #{id} on {seeded.processorName}'s processor{" "}
                <span className="font-mono text-ink">
                  {truncateMiddle(cpu)}
                </span>
                , a parent circuit the GateQuest team taped out for the{" "}
                <Link href={`/play/${seeded.missionId}`} className={LINK}>
                  {seeded.missionTitle}
                </Link>{" "}
                mission. Its author, and the author of each circuit it reuses,
                come from GateQuest's pinned records. Everything else on this
                page is read live from X Layer, next to what this browser works
                out from the netlist it read.
              </>
            ) : (
              <>
                Circuit #{id} on processor{" "}
                <span className="font-mono text-ink">
                  {truncateMiddle(cpu)}
                </span>
                . It is not in GateQuest's curated list, so nothing on this page
                comes from GateQuest's pinned registry. X Layer's answers appear
                next to what this browser works out from the netlist it read.
              </>
            )}
          </p>
          {gateHref ? (
            <div className="mt-5 flex flex-wrap gap-3">
              <ButtonLink href={gateHref} variant="primary">
                Use in the loading gate
              </ButtonLink>
            </div>
          ) : null}
        </div>
        {chip ? (
          <ChipTray className="[--chip-scale:17px] max-sm:hidden md:min-h-44">
            <ModuleChip chip={chip} />
          </ChipTray>
        ) : refused || blocking ? null : (
          <ChipTray className="min-h-32 max-sm:hidden md:min-h-44">
            <span className="text-meta text-graphite">
              The chip appears once its pins are read
            </span>
          </ChipTray>
        )}
      </header>

      {refused ? (
        <div className="mt-8">
          <RefusedNotice cpu={cpu} />
        </div>
      ) : blocking ? (
        <div className="mt-8">
          <FailedNotice
            failure={blocking}
            cpu={cpu}
            id={id}
            onRetry={reads.retry}
          />
        </div>
      ) : (
        <>
          <div className="mt-8 grid gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] lg:items-start">
            <TruthTablePanel
              info={info}
              table={table}
              local={localTable(closure, liveInfo)}
              pinned={pinned}
              pinnedProblem={pinnedProblem}
              inputNames={inputNames}
              outputNames={outputNames}
              source={source}
              onReadAgain={reads.readTable}
            />
            <div className="grid gap-6">
              <ChainFactsPanel
                cpu={cpu}
                circuitId={id}
                registration={registration}
                info={info}
                owner={owner}
              />
              {curated ? (
                <PinnedRecordPanel module={curated} evidence={evidence} />
              ) : null}
            </div>
          </div>
          <NetlistPanel
            closure={closure}
            info={info}
            circuitId={id}
            nameOf={nameOf}
            authorOf={authorOf}
            className="mt-6"
          />
          <ReproducePanel
            cpu={cpu}
            circuitId={id}
            info={info}
            table={table}
            className="mt-6"
          />
        </>
      )}
    </article>
  );
}
