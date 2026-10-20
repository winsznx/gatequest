"use client";

import type { CuratedModule } from "@gatequest/content";
import { type Bit, X_LAYER } from "@gatequest/tapeout";
import { type ReactElement, useRef } from "react";
import {
  formatBlock,
  formatElapsed,
  formatLatency,
  sentenceCase,
} from "@/components/machine/format";
import { elapsedSince, useClock } from "@/components/machine/use-clock";
import { Button } from "@/components/ui/button";
import { cx } from "@/components/ui/class-names";
import { CopyButton } from "@/components/ui/copy-button";
import { HexValue } from "@/components/ui/hex-value";
import { IconCaution, IconFault, IconPass } from "@/components/ui/icons";
import { Notice } from "@/components/ui/notice";
import { Panel } from "@/components/ui/panel";
import { SourceLabel } from "@/components/ui/source-label";
import { ValuePill } from "@/components/ui/value-pill";
import type { MachinePort } from "@/lib/machine-state";
import {
  type ComparedRow,
  type ComparisonReceipt,
  castCommand,
  type RowVerdict,
} from "@/lib/mission-machine";
import { curatedModuleLabel } from "@/lib/module-machine";
import type { ChainTable } from "@/lib/use-chain-read";
import { ModuleCredit } from "./module-credit";

const VERDICTS: Record<
  RowVerdict,
  { words: string; tone: string; Icon: typeof IconPass }
> = {
  match: { words: "Match", tone: "text-pass-ink", Icon: IconPass },
  differs: { words: "Differs", tone: "text-fault-ink", Icon: IconFault },
  "no-signal": {
    words: "No signal",
    tone: "text-caution-ink",
    Icon: IconCaution,
  },
};

function cases(count: number): string {
  return count === 1 ? "1 case" : `${count} cases`;
}

/** One sentence about the whole comparison, built from the same rows as the table. */
function summary(rows: readonly ComparedRow[]): string {
  const total = rows.length;
  const differs = rows.filter((row) => row.verdict === "differs").length;
  const floating = rows.filter((row) => row.verdict === "no-signal").length;
  if (differs === 0 && floating === 0) {
    return `Your draft matches the reference on all ${cases(total)}.`;
  }
  const parts: string[] = [];
  if (differs > 0) parts.push(`differs on ${differs} of ${cases(total)}`);
  if (floating > 0) {
    parts.push(`gives no signal on ${floating} of ${cases(total)}`);
  }
  return `Your draft ${parts.join(" and ")}.`;
}

function Pills({
  values,
  ports,
}: {
  values: readonly (Bit | null)[];
  ports: readonly MachinePort[];
}): ReactElement {
  return (
    <span className="inline-flex gap-1">
      {values.map((value, i) => {
        const label = ports[i]?.label ?? `Output ${i + 1}`;
        // Port names can repeat, so a pill is identified by its position.
        return (
          <ValuePill
            key={`${i}:${label}`}
            value={value}
            label={label}
            size="sm"
          />
        );
      })}
    </span>
  );
}

function PendingClock({ startedAt }: { startedAt: number }): ReactElement {
  const clock = useClock(true);
  return (
    <span className="flex items-center gap-2 text-meta text-graphite">
      <SourceLabel source="pending" size="sm" />
      {clock ? (
        <span className="font-mono text-caution-ink tabular-nums">
          {formatElapsed(elapsedSince(startedAt, clock))}
        </span>
      ) : null}
    </span>
  );
}

interface ReferencePanelProps {
  module: CuratedModule;
  table: ChainTable;
  /** Each chain row beside the draft's outputs when the comparison was asked for. */
  compared: readonly ComparedRow[];
  receipt: ComparisonReceipt | null;
  /** The draft changed after the comparison was asked for. */
  outdated: boolean;
  inputs: readonly MachinePort[];
  outputs: readonly MachinePort[];
  onCompare: () => void;
  onCancel: () => void;
}

/**
 * Compares the learner's draft with a circuit already published on X Layer. The draft
 * never leaves the browser; one read evaluates the reference on every case at one
 * block. Chain values appear only once that read has answered, and a comparison whose
 * draft has since changed is shown as out of date, never as a match. The compare button
 * stays in one place through every state, so it keeps keyboard focus while it works.
 */
export function ReferencePanel({
  module,
  table,
  compared,
  receipt,
  outdated,
  inputs,
  outputs,
  onCompare,
  onCancel,
}: ReferencePanelProps): ReactElement {
  const compareButton = useRef<HTMLButtonElement>(null);
  const rowCount = 2 ** module.nIn;
  const command = receipt ? castCommand(receipt.first) : null;
  const pending = table.status === "pending";
  const done = table.status === "done" && receipt !== null;

  function cancel(): void {
    onCancel();
    // Cancel goes away with the read it stops; the compare button is where to go next.
    compareButton.current?.focus();
  }

  return (
    <Panel
      title="X Layer reference"
      description={`Check your draft against ${curatedModuleLabel(module)}, a circuit already published on X Layer.`}
      bodyClassName="space-y-4"
    >
      <ModuleCredit module={module} />

      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            ref={compareButton}
            variant={
              table.status === "idle" || outdated ? "primary" : "secondary"
            }
            loading={pending}
            loadingLabel="Comparing on X Layer"
            onClick={onCompare}
          >
            {table.status === "idle"
              ? "Compare with X Layer reference"
              : "Compare again"}
          </Button>
          {table.status === "pending" ? (
            <>
              <Button variant="quiet" onClick={cancel}>
                Cancel
              </Button>
              <PendingClock startedAt={table.startedAt} />
            </>
          ) : null}
        </div>
        {table.status === "idle" ? (
          <p className="text-meta text-graphite">
            Your draft stays in this browser. One read evaluates the reference
            on all {cases(rowCount)} at a single block.
          </p>
        ) : null}
      </div>

      {pending && outdated ? (
        <Notice
          tone="caution"
          live
          title="You changed your draft while this comparison was on its way."
        >
          Its answer is for the draft you compared, so it will show as out of
          date. Compare again to check your board as it is now.
        </Notice>
      ) : null}

      {table.status === "error" ? (
        <Notice tone="fault" live title="The X Layer comparison failed.">
          {sentenceCase(table.message)}
        </Notice>
      ) : null}

      {done ? (
        <div className="space-y-4">
          {outdated ? (
            <Notice tone="caution" live title="This comparison is out of date.">
              You changed your draft after it ran, so it no longer says whether
              your board matches. The X Layer values below are still what the
              reference returned. Compare again to check your board as it is
              now.
            </Notice>
          ) : null}
          <p className="text-ink">
            Your draft ran in this browser. The reference circuit was evaluated
            on X Layer.
          </p>
          <div className="flex flex-wrap gap-1.5">
            <SourceLabel source="LOCAL_DRAFT" size="sm" />
            <SourceLabel source="CHAIN_REFERENCE" size="sm" />
          </div>
          <div
            className={cx(
              "@container -mx-1 overflow-x-auto px-1",
              // Stale values stay at full contrast; the dashed frame and caption say they are old.
              outdated &&
                "mx-0 rounded-control border border-dashed border-caution-ink/60 px-2 pb-1",
            )}
          >
            <table className="w-full border-separate border-spacing-0 text-meta">
              <caption
                className={
                  outdated
                    ? "caption-top py-1.5 text-left text-meta-sm font-medium text-caution-ink"
                    : "sr-only"
                }
              >
                {outdated
                  ? "Out of date: what the X Layer reference returned for every case"
                  : "Your local draft beside the X Layer reference for every input case"}
              </caption>
              <thead>
                <tr className="text-left align-bottom text-meta-sm text-graphite">
                  <th scope="col" className="py-1.5 pr-1 font-medium">
                    Inputs
                  </th>
                  {outdated ? null : (
                    <th scope="col" className="py-1.5 pr-1 font-medium">
                      Local draft
                    </th>
                  )}
                  <th scope="col" className="py-1.5 pr-1 font-medium">
                    X Layer reference
                  </th>
                  {outdated ? null : (
                    <th scope="col" className="py-1.5 font-medium">
                      Match
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {compared.map((row) => {
                  const verdict = VERDICTS[row.verdict];
                  const cell = "border-t border-rule py-1.5 pr-1 align-middle";
                  return (
                    <tr key={row.packedInput}>
                      <td className={cell}>
                        <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                          <Pills values={row.inputs} ports={inputs} />
                          <span className="font-mono text-meta-sm text-graphite">
                            {row.packedInput}
                          </span>
                        </span>
                      </td>
                      {outdated ? null : (
                        <td className={cell}>
                          <Pills values={row.local} ports={outputs} />
                        </td>
                      )}
                      <td className={cell}>
                        <Pills values={row.chain} ports={outputs} />
                      </td>
                      {outdated ? null : (
                        <td className={cx(cell, "pr-0")}>
                          <span
                            title={verdict.words}
                            className="inline-flex items-center gap-1 whitespace-nowrap font-medium text-ink"
                          >
                            <verdict.Icon
                              size={14}
                              className={cx("shrink-0", verdict.tone)}
                            />
                            {/* In the narrow inspector column the icon's shape carries the verdict. */}
                            <span className="sr-only @min-[18rem]:not-sr-only">
                              {verdict.words}
                            </span>
                          </span>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {outdated ? null : (
            <output className="block font-medium text-ink">
              {summary(compared)}
            </output>
          )}

          <dl className="space-y-2.5 text-meta">
            <div>
              <dt className="text-graphite">Evaluated at block</dt>
              <dd>
                <a
                  href={X_LAYER.explorer.blockUrl(receipt.blockNumber)}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-chip font-mono text-signal-hi-ink underline decoration-signal-hi-ink/40 underline-offset-2 hover:decoration-current"
                >
                  {formatBlock(receipt.blockNumber)}
                  <span className="sr-only">
                    {" "}
                    (block on {X_LAYER.explorer.name}, opens in a new tab)
                  </span>
                </a>
              </dd>
            </div>
            <div>
              <dt className="text-graphite">Answered in</dt>
              <dd className="text-ink">
                <span className="font-mono">
                  {formatLatency(receipt.elapsedMs)}
                </span>{" "}
                from the moment you asked
              </dd>
            </div>
            <div>
              <dt className="text-graphite">eth_call time</dt>
              <dd className="text-ink">
                <span className="font-mono">
                  {formatLatency(receipt.callMs)}
                </span>
                {receipt.calls === 1
                  ? ", one call for every case"
                  : ` over ${receipt.calls} calls`}
              </dd>
            </div>
            <div>
              <dt className="text-graphite">Answered by</dt>
              <dd className="break-all text-ink">
                {receipt.rpcHost}
                {receipt.failover ? (
                  <span className="text-graphite"> {receipt.failover}</span>
                ) : null}
              </dd>
            </div>
            <div>
              <dt className="text-graphite">
                Calldata for case{" "}
                <span className="font-mono">{receipt.first.packedInput}</span>
              </dt>
              <dd>
                <HexValue
                  value={receipt.first.calldata}
                  label="eval calldata"
                  head={10}
                  tail={6}
                  size="sm"
                />
              </dd>
            </div>
            {command ? (
              <div>
                <dt className="text-graphite">Repeat this read yourself</dt>
                <dd className="mt-1 space-y-1.5">
                  <code className="block rounded-control border border-rule bg-tray px-2.5 py-2 font-mono text-meta-sm break-all text-ink">
                    {command}
                  </code>
                  <CopyButton
                    value={command}
                    label="reproduce command"
                    variant="text"
                  />
                </dd>
              </div>
            ) : null}
          </dl>
        </div>
      ) : null}
    </Panel>
  );
}
