"use client";

import {
  type Address,
  type Bit,
  type ChainEvaluation,
  indexToBits,
  packBits,
} from "@gatequest/tapeout";
import {
  type ReactElement,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  formatBlock,
  formatElapsed,
  formatLatency,
} from "@/components/machine/format";
import { elapsedSince, useClock } from "@/components/machine/use-clock";
import { BlockLink, OutputBits } from "@/components/modules/chain-values";
import { Button } from "@/components/ui/button";
import { cx } from "@/components/ui/class-names";
import { IconFault, IconPass } from "@/components/ui/icons";
import { SourceLabel } from "@/components/ui/source-label";
import { sameBits } from "@/lib/bits";
import { getReader } from "@/lib/chain";
import { explainReadFailure } from "@/lib/read-failure";
import { failoverNote, rpcHost } from "@/lib/rpc-host";

export interface MeasureTarget {
  cpu: Address;
  circuitId: string;
  /** "XOR #1 on OnlyTestXLayer" */
  name: string;
  inputNames: readonly string[];
  outputNames: readonly string[];
  /** The pinned table, to flag an answer that differs from it. */
  pinnedTable: readonly (readonly Bit[])[];
}

/** Three different rows, sent one after another so each one is timed on its own. */
const SAMPLE_ROWS = [1, 2, 3] as const;

type Probe = { row: number; inputs: Bit[] } & (
  | { status: "queued" }
  | { status: "pending"; startedAt: number }
  | {
      status: "done";
      evaluation: ChainEvaluation;
      /** From the request to the answer, endpoints that gave no answer included. */
      elapsedMs: number;
    }
  | { status: "failed"; message: string }
  | { status: "stopped"; reason: string }
);

const COLUMNS = [
  "Inputs",
  "Answer",
  "Answered in",
  "eth_call",
  "Block",
  "Answered by",
] as const;

type Column = (typeof COLUMNS)[number];

/** Every column's content for one read; a hook because a waiting read runs a clock. */
function useProbeCells(
  probe: Probe,
  target: MeasureTarget,
): Record<Column, ReactNode> {
  const clock = useClock(probe.status === "pending");
  const inputs = probe.inputs
    .map((bit, pin) => `${target.inputNames[pin] ?? `In ${pin}`}=${bit}`)
    .join(", ");
  const waiting =
    probe.status === "queued" ? (
      <span className="text-graphite">Queued</span>
    ) : probe.status === "pending" ? (
      <span className="text-caution-ink">Waiting</span>
    ) : (
      <span className="text-graphite">None</span>
    );

  let answer: ReactNode;
  if (probe.status === "done") {
    const pinned = target.pinnedTable[probe.row];
    const agrees =
      pinned !== undefined && sameBits(probe.evaluation.outputs, pinned);
    answer = (
      <>
        <SourceLabel source="CHAIN_REFERENCE" size="sm" />
        <OutputBits
          bits={probe.evaluation.outputs}
          names={target.outputNames}
        />
        <span
          className={cx(
            "inline-flex items-center gap-1",
            agrees ? "text-pass-ink" : "font-semibold text-fault-ink",
          )}
        >
          {agrees ? (
            <IconPass size={14} className="shrink-0" />
          ) : (
            <IconFault size={14} className="shrink-0" />
          )}
          {agrees
            ? "Same as the pinned table"
            : "Differs from the pinned table"}
        </span>
      </>
    );
  } else if (probe.status === "pending") {
    answer = (
      <>
        <SourceLabel source="pending" size="sm" />
        {clock ? (
          <span className="font-mono text-caution-ink tabular-nums">
            {formatElapsed(elapsedSince(probe.startedAt, clock))}
          </span>
        ) : null}
      </>
    );
  } else if (probe.status === "failed") {
    answer = (
      <>
        <SourceLabel source="unavailable" size="sm" />
        <span className="text-fault-ink">{probe.message}</span>
      </>
    );
  } else if (probe.status === "stopped") {
    answer = <span className="text-graphite">{probe.reason}</span>;
  } else {
    answer = <span className="text-graphite">Queued</span>;
  }

  const done = probe.status === "done" ? probe : null;
  const failover = done ? failoverNote(done.evaluation.rpcUrl) : null;
  return {
    Inputs: (
      <>
        <span>{inputs}</span>
        <span className="font-mono text-graphite">
          {packBits(probe.inputs)}
        </span>
      </>
    ),
    Answer: answer,
    "Answered in": done ? (
      <span className="font-mono">{formatLatency(done.elapsedMs)}</span>
    ) : (
      waiting
    ),
    eth_call: done ? (
      <span className="font-mono">
        {formatLatency(done.evaluation.latencyMs)}
      </span>
    ) : (
      waiting
    ),
    Block: done ? <BlockLink block={done.evaluation.blockNumber} /> : waiting,
    "Answered by": done ? (
      <span className="break-all">
        <span className="font-mono">{rpcHost(done.evaluation.rpcUrl)}</span>
        {failover ? (
          <>
            {" "}
            <span className="block text-graphite">{failover}</span>
          </>
        ) : null}
      </span>
    ) : (
      waiting
    ),
  };
}

/** Below md: each read as a stack of labelled values. */
function ProbeCard({
  probe,
  target,
}: {
  probe: Probe;
  target: MeasureTarget;
}): ReactElement {
  const cells = useProbeCells(probe, target);
  return (
    <dl className="grid gap-x-6 gap-y-3 p-4 sm:grid-cols-2">
      {COLUMNS.map((column) => (
        <div key={column} className="min-w-0">
          <dt className="text-meta-sm text-graphite">{column}</dt>
          <dd className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-meta text-ink">
            {cells[column]}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** From md: one row of the table. */
function ProbeRow({
  probe,
  target,
}: {
  probe: Probe;
  target: MeasureTarget;
}): ReactElement {
  const cells = useProbeCells(probe, target);
  return (
    <tr className="border-t border-rule align-top">
      {COLUMNS.map((column) => (
        <td key={column} className="px-4 py-3">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-meta text-ink">
            {cells[column]}
          </span>
        </td>
      ))}
    </tr>
  );
}

/** What a screen reader hears once the three reads have settled. */
function settledSummary(probes: readonly Probe[]): string {
  if (
    probes.some(
      (probe) => probe.status === "queued" || probe.status === "pending",
    )
  ) {
    return "";
  }
  const failedAt = probes.findIndex((probe) => probe.status === "failed");
  const failed = probes[failedAt];
  if (failed?.status === "failed") {
    return `Read ${failedAt + 1} of ${probes.length} failed. ${failed.message}`;
  }
  const done = probes.flatMap((probe) =>
    probe.status === "done" ? [probe] : [],
  );
  if (done.length !== probes.length || done.length === 0) return "";
  const blocks = done.map((probe) => probe.evaluation.blockNumber);
  const times = done.map((probe) => formatLatency(probe.elapsedMs));
  return `${done.length} reads answered at blocks ${blocks.map(formatBlock).join(", ")}, in ${times.join(", ")}.`;
}

/**
 * Times three eval calls from this browser. Nothing is measured until the button is pressed and
 * nothing is kept: every number shown comes from the reads just made.
 */
export function MeasureLatency({
  target,
}: {
  target: MeasureTarget;
}): ReactElement {
  const [probes, setProbes] = useState<Probe[] | null>(null);
  const inFlight = useRef<AbortController | null>(null);

  // Leaving the page (or Next keeping it hidden) cancels the reads, so none can finish unseen.
  useEffect(
    () => () => {
      inFlight.current?.abort();
      inFlight.current = null;
      setProbes(
        (current) =>
          current?.map((probe) =>
            probe.status === "queued" || probe.status === "pending"
              ? {
                  row: probe.row,
                  inputs: probe.inputs,
                  status: "stopped",
                  reason: "Stopped when you left the page",
                }
              : probe,
          ) ?? null,
      );
    },
    [],
  );

  const measuring =
    probes?.some(
      (probe) => probe.status === "queued" || probe.status === "pending",
    ) ?? false;

  async function measure(): Promise<void> {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    const nIn = target.inputNames.length;
    const rows = SAMPLE_ROWS.map((row) => ({
      row,
      inputs: indexToBits(row, nIn),
    }));
    const update = (row: number, next: Probe): void => {
      setProbes(
        (current) =>
          current?.map((probe) => (probe.row === row ? next : probe)) ?? null,
      );
    };
    setProbes(rows.map((row) => ({ ...row, status: "queued" })));

    const reader = getReader();
    const ref = { cpu: target.cpu, id: BigInt(target.circuitId) };
    for (const { row, inputs } of rows) {
      update(row, { row, inputs, status: "pending", startedAt: Date.now() });
      const started = performance.now();
      try {
        const evaluation = await reader.evaluate(ref, inputs, {
          signal: controller.signal,
          nOut: target.outputNames.length,
        });
        if (controller.signal.aborted) return;
        update(row, {
          row,
          inputs,
          status: "done",
          evaluation,
          elapsedMs: performance.now() - started,
        });
      } catch (error) {
        if (controller.signal.aborted) return;
        const { message } = explainReadFailure(error);
        setProbes(
          (current) =>
            current?.map((probe) =>
              probe.row === row
                ? { row, inputs, status: "failed", message }
                : probe.status === "queued"
                  ? {
                      row: probe.row,
                      inputs: probe.inputs,
                      status: "stopped",
                      reason: "Not sent, because the read before it failed",
                    }
                  : probe,
            ) ?? null,
        );
        return;
      }
    }
    if (inFlight.current === controller) inFlight.current = null;
  }

  return (
    <div>
      <Button
        variant="primary"
        onClick={() => void measure()}
        loading={measuring}
        loadingLabel="Reading from X Layer"
      >
        {probes ? "Run three reads again" : "Run three reads on X Layer"}
      </Button>
      <output className="sr-only">
        {probes ? settledSummary(probes) : ""}
      </output>
      {probes ? (
        <>
          <ol
            aria-label="Reads from this browser"
            className="mt-5 divide-y divide-rule rounded-panel border border-rule bg-paper md:hidden"
          >
            {probes.map((probe) => (
              <li key={probe.row}>
                <ProbeCard probe={probe} target={target} />
              </li>
            ))}
          </ol>
          <div className="mt-5 hidden overflow-x-auto rounded-panel border border-rule bg-paper md:block">
            <table className="w-full border-collapse text-left">
              <caption className="sr-only">Reads from this browser</caption>
              <thead>
                <tr className="text-meta-sm text-graphite">
                  {COLUMNS.map((column) => (
                    <th
                      key={column}
                      scope="col"
                      className="px-4 pt-3 pb-2 font-medium"
                    >
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {probes.map((probe) => (
                  <ProbeRow key={probe.row} probe={probe} target={target} />
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </div>
  );
}
