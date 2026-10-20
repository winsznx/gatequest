"use client";

import type { Bit, ChainEvaluation, CircuitInfo } from "@gatequest/tapeout";
import type { ReactElement, ReactNode } from "react";
import {
  formatElapsed,
  formatLatency,
  sentenceCase,
} from "@/components/machine/format";
import { elapsedSince, useClock } from "@/components/machine/use-clock";
import { Button } from "@/components/ui/button";
import { cx } from "@/components/ui/class-names";
import { IconFault, IconPass } from "@/components/ui/icons";
import { Notice } from "@/components/ui/notice";
import { Panel } from "@/components/ui/panel";
import { SourceLabel } from "@/components/ui/source-label";
import type { ChainSource } from "@/lib/machine-state";
import { failoverNote, rpcHost } from "@/lib/rpc-host";
import type { ChainTable } from "@/lib/use-chain-read";
import {
  BlockLink,
  OutputBits,
  Pending,
  ScrollRegion,
  Unread,
} from "./chain-values";
import { countOf, formatInteger } from "./format";
import {
  type ComparisonRow,
  compareTruthTables,
  outOfLine,
  rowVerdict,
  type TableComparison,
} from "./truth-table-comparison";
import { MAX_TABLE_INPUTS, type ReadStep } from "./use-circuit-reads";

export type LocalTable =
  | { status: "waiting" }
  | { status: "failed"; reason: string }
  | { status: "done"; rows: Bit[][] };

export interface PinnedTable {
  rows: readonly (readonly Bit[])[];
  block: number;
  date: string;
}

export interface TruthTablePanelProps {
  info: ReadStep<CircuitInfo>;
  table: ChainTable;
  local: LocalTable;
  pinned: PinnedTable | null;
  /** Why a curated module's pinned table cannot be lined up with the circuit as it is now. */
  pinnedProblem: string | null;
  inputNames: readonly string[];
  outputNames: readonly string[];
  /** The label a finished X Layer read carries. */
  source: ChainSource;
  onReadAgain: () => void;
  className?: string;
}

/** The eth_calls behind a table read: rows of one Multicall3 batch share its timing and endpoint. */
function batchesOf(rows: readonly ChainEvaluation[]): ChainEvaluation[] {
  const seen = new Map<string, ChainEvaluation>();
  for (const row of rows) {
    const key = `${row.startedAt}:${row.latencyMs}:${row.rpcUrl}`;
    if (!seen.has(key)) seen.set(key, row);
  }
  return [...seen.values()];
}

function ReadStatus({
  table,
  rows,
  source,
}: {
  table: ChainTable;
  rows: number;
  source: ChainSource;
}): ReactElement | null {
  const clock = useClock(table.status === "pending");
  if (table.status === "pending") {
    return (
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-graphite">
        <SourceLabel source="pending" size="sm" />
        <span>
          Reading {countOf(rows, "row")} at one block
          {clock ? (
            <span className="font-mono text-caution-ink tabular-nums">
              {" "}
              {formatElapsed(elapsedSince(table.startedAt, clock))}
            </span>
          ) : null}
        </span>
      </p>
    );
  }
  if (table.status === "error") {
    return (
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-fault-ink">
        <SourceLabel source="unavailable" size="sm" />
        <span>{table.message}</span>
      </p>
    );
  }
  if (table.status === "done") {
    const [first] = table.rows;
    if (!first) return null;
    const batches = batchesOf(table.rows);
    const total = batches.reduce((sum, batch) => sum + batch.latencyMs, 0);
    const failover = failoverNote(first.rpcUrl);
    return (
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-graphite">
        <SourceLabel source={source} size="sm" />
        <span>
          Block <BlockLink block={first.blockNumber} />, answered by{" "}
          <span className="font-mono text-ink">{rpcHost(first.rpcUrl)}</span>
          {failover ? ` ${failover}` : null} in{" "}
          {countOf(batches.length, "eth_call")} after{" "}
          <span className="font-mono text-ink">
            {formatLatency(table.elapsedMs)}
          </span>{" "}
          (eth_call time{" "}
          <span className="font-mono text-ink">{formatLatency(total)}</span>)
        </span>
      </p>
    );
  }
  return null;
}

function Summary({
  comparison,
  table,
  local,
  pinned,
}: {
  comparison: TableComparison;
  table: ChainTable;
  local: LocalTable;
  pinned: PinnedTable | null;
}): ReactElement | null {
  const total = comparison.rows.length;
  const of = (count: number): string =>
    `${formatInteger(count)} of ${countOf(total, "row")}`;
  const lines: string[] = [];
  if (comparison.mismatchesWithLocal > 0) {
    lines.push(
      `X Layer disagrees with this browser's TAP-02 evaluator on ${of(comparison.mismatchesWithLocal)}.`,
    );
  }
  if (comparison.mismatchesWithPinned > 0 && pinned) {
    lines.push(
      `X Layer disagrees with the table pinned on ${pinned.date} on ${of(comparison.mismatchesWithPinned)}.`,
    );
  }
  if (comparison.mismatchesLocalPinned > 0 && pinned) {
    lines.push(
      `This browser's evaluator disagrees with the pinned table on ${of(comparison.mismatchesLocalPinned)}.`,
    );
  }

  if (lines.length > 0) {
    return (
      <Notice
        tone="fault"
        live
        title={<span className="font-semibold">Mismatch. {lines[0]}</span>}
      >
        {lines.slice(1).map((line) => (
          <span key={line} className="block text-ink">
            {line}
          </span>
        ))}
        <span className="mt-1 block">
          {comparison.mismatchesWithLocal > 0
            ? "The local evaluator ran the netlist this processor returned, so one of the two evaluators does not follow TAP-02 for this circuit. "
            : ""}
          {comparison.mismatchesWithPinned > 0
            ? "Processors are upgradeable, so a circuit's behavior can change after it was pinned. The live answer is what X Layer says now. "
            : ""}
          The rows that disagree are marked in the table.
        </span>
      </Notice>
    );
  }

  if (table.status !== "done" || comparison.answered < total) return null;
  if (local.status === "done" || pinned) {
    const sources =
      local.status === "done" && pinned
        ? `X Layer, this browser's TAP-02 evaluator and the table pinned on ${pinned.date}`
        : local.status === "done"
          ? "X Layer and this browser's TAP-02 evaluator"
          : `X Layer and the table pinned on ${pinned?.date ?? ""}`;
    return (
      <Notice tone="pass" live title={`All ${countOf(total, "row")} agree.`}>
        {sources} give the same outputs for every input.
      </Notice>
    );
  }
  return null;
}

function VerdictCell({
  row,
  table,
}: {
  row: ComparisonRow;
  table: ChainTable;
}): ReactElement {
  const verdict = rowVerdict(row);
  // On a phone the icon carries the verdict, so the table fits without scrolling.
  if (verdict === "mismatch") {
    return (
      <span className="inline-flex items-center gap-1 font-semibold text-fault-ink">
        <IconFault size={14} className="shrink-0" />
        <span className="sr-only sm:not-sr-only">Mismatch</span>
      </span>
    );
  }
  if (verdict === "match") {
    return (
      <span className="inline-flex items-center gap-1 text-pass-ink">
        <IconPass size={14} className="shrink-0" />
        <span className="sr-only sm:not-sr-only">Match</span>
      </span>
    );
  }
  if (verdict === "unchecked") {
    return <span className="text-graphite">Nothing to compare</span>;
  }
  return table.status === "pending" ? (
    <span className="text-caution-ink">Waiting</span>
  ) : (
    <span className="text-graphite">Not read</span>
  );
}

const CELL = "px-1 py-1.5 sm:px-2";
const HEADER = "px-1 py-2 align-bottom font-medium sm:px-2";
/** The packed byte repeats the input bits, so phones leave it out. */
const PACKED = "hidden sm:table-cell";

function OutputCell({
  bits,
  names,
  flagged,
  empty,
}: {
  bits: Bit[] | null;
  names: readonly string[];
  flagged: boolean;
  empty: ReactNode;
}): ReactElement {
  return (
    <td
      className={cx(
        CELL,
        flagged && "outline-2 -outline-offset-2 outline-fault-ink",
      )}
    >
      {bits ? <OutputBits bits={bits} names={names} /> : empty}
      {flagged ? <span className="sr-only"> (out of line)</span> : null}
    </td>
  );
}

interface TableBodyProps {
  comparison: TableComparison;
  table: ChainTable;
  local: LocalTable;
  pinned: PinnedTable | null;
  inputNames: readonly string[];
  outputNames: readonly string[];
}

function ComparisonTable({
  comparison,
  table,
  local,
  pinned,
  inputNames,
  outputNames,
}: TableBodyProps): ReactElement {
  const inputColumns = inputNames.map((name, pin) => ({
    id: `input-${pin}`,
    pin,
    name,
  }));
  const liveEmpty =
    table.status === "pending" ? (
      <span className="text-caution-ink">waiting</span>
    ) : (
      <span className="text-graphite">not read</span>
    );
  const localEmpty =
    local.status === "waiting" ? (
      <span className="text-caution-ink">waiting</span>
    ) : (
      <span className="text-graphite">unavailable</span>
    );
  return (
    <ScrollRegion label="Truth table" className="mt-4">
      <table className="w-full border-collapse text-left text-meta">
        <caption className="sr-only">
          Truth table, one row per input combination: what X Layer returned,
          what this browser computed
          {pinned ? ", what was pinned" : ""} and whether they agree
        </caption>
        <thead>
          <tr className="border-b border-rule text-graphite">
            {inputColumns.map((column) => (
              <th key={column.id} scope="col" className={HEADER}>
                {column.name}
              </th>
            ))}
            <th scope="col" className={cx(HEADER, PACKED)}>
              Packed
            </th>
            <th scope="col" className={HEADER}>
              X Layer
            </th>
            <th scope="col" className={HEADER}>
              This browser
            </th>
            {pinned ? (
              <th scope="col" className={HEADER}>
                Pinned
              </th>
            ) : null}
            <th scope="col" className={HEADER}>
              Result
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-rule">
          {comparison.rows.map((row) => {
            const odd = outOfLine(row);
            const mismatch = rowVerdict(row) === "mismatch";
            return (
              <tr
                key={row.packedInput}
                className={cx(mismatch && "bg-fault/8")}
              >
                {inputColumns.map((column) => (
                  <td key={column.id} className={cx(CELL, "font-mono")}>
                    {row.inputs[column.pin]}
                  </td>
                ))}
                <td className={cx(CELL, PACKED, "font-mono text-graphite")}>
                  {row.packedInput}
                </td>
                <OutputCell
                  bits={row.live?.outputs ?? null}
                  names={outputNames}
                  flagged={odd.live}
                  empty={liveEmpty}
                />
                <OutputCell
                  bits={row.local}
                  names={outputNames}
                  flagged={odd.local}
                  empty={localEmpty}
                />
                {pinned ? (
                  <OutputCell
                    bits={row.pinned}
                    names={outputNames}
                    flagged={odd.pinned}
                    empty={<span className="text-graphite">none</span>}
                  />
                ) : null}
                <td className={CELL}>
                  <VerdictCell row={row} table={table} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

function PanelBody({
  info,
  table,
  local,
  pinned,
  pinnedProblem,
  inputNames,
  outputNames,
  source,
}: Omit<TruthTablePanelProps, "onReadAgain" | "className">): ReactElement {
  if (info.status === "pending") {
    return <Pending>Reading the circuit's pins from X Layer</Pending>;
  }
  if (info.status === "failed") {
    return <Unread>Not read: {info.message}</Unread>;
  }
  const { nIn, nOut, nState } = info.value;
  if (nState > 0) {
    return (
      <Notice tone="info" title="This is a sequential circuit.">
        It keeps {countOf(nState, "state bit")} between beats, so its outputs
        depend on what happened before and eval refuses it with "has latch: use
        step". GateQuest evaluates combinational circuits only for now.
      </Notice>
    );
  }
  if (nIn > MAX_TABLE_INPUTS) {
    return (
      <Notice
        tone="info"
        title={`This circuit has ${countOf(nIn, "input")}, so its table has ${formatInteger(2 ** nIn)} rows.`}
      >
        GateQuest reads whole truth tables for circuits with up to{" "}
        {MAX_TABLE_INPUTS} inputs.
      </Notice>
    );
  }

  const comparison = compareTruthTables({
    nIn,
    live: table.status === "done" ? table.rows : null,
    local: local.status === "done" ? local.rows : null,
    pinned: pinned?.rows ?? null,
  });
  return (
    <>
      <ReadStatus table={table} rows={2 ** nIn} source={source} />
      <p className="mt-2 max-w-measure text-meta text-graphite">
        {countOf(nIn, "input")} and {countOf(nOut, "output")}, in pin order.
        <span className="hidden sm:inline">
          {" "}
          Packed is the byte string eval receives: input 0 is its lowest bit.
        </span>
      </p>
      <div className="mt-4 space-y-3">
        <Summary
          comparison={comparison}
          table={table}
          local={local}
          pinned={pinned}
        />
        {local.status === "failed" ? (
          <Notice
            tone="caution"
            title="This browser could not evaluate the netlist."
          >
            {sentenceCase(local.reason)}.
          </Notice>
        ) : null}
        {pinnedProblem ? (
          <Notice tone="caution" title="The pinned table no longer lines up.">
            {pinnedProblem}
          </Notice>
        ) : null}
      </div>
      <ComparisonTable
        comparison={comparison}
        table={table}
        local={local}
        pinned={pinned}
        inputNames={inputNames}
        outputNames={outputNames}
      />
    </>
  );
}

export function TruthTablePanel({
  onReadAgain,
  className,
  ...body
}: TruthTablePanelProps): ReactElement {
  const { info, table, pinned } = body;
  const readable =
    info.status === "done" &&
    info.value.nState === 0 &&
    info.value.nIn <= MAX_TABLE_INPUTS;
  return (
    <Panel
      title="Truth table"
      description={
        <>
          Every input row evaluated on X Layer, next to GateQuest's TAP-02
          evaluator running this circuit's netlist in your browser
          {pinned ? ` and the table pinned on ${pinned.date}` : ""}.
        </>
      }
      actions={
        readable && table.status !== "idle" ? (
          <Button
            size="sm"
            onClick={onReadAgain}
            loading={table.status === "pending"}
            loadingLabel="Reading"
          >
            Read again on X Layer
          </Button>
        ) : undefined
      }
      className={className}
    >
      <PanelBody {...body} />
    </Panel>
  );
}
