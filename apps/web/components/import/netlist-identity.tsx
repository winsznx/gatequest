"use client";

import type { TruthRow } from "@gatequest/circuitverse";
import {
  CURATED_MODULES,
  CURATED_REGISTRY,
  type CuratedModule,
} from "@gatequest/content";
import type { CompileResult } from "@gatequest/logic";
import { X_LAYER } from "@gatequest/tapeout";
import { type ReactElement, type ReactNode, useRef } from "react";
import { circuitPath } from "@/components/modules/circuit-target";
import { Button } from "@/components/ui/button";
import { ButtonLink } from "@/components/ui/button-link";
import { cx } from "@/components/ui/class-names";
import { HexValue } from "@/components/ui/hex-value";
import { IconPass } from "@/components/ui/icons";
import { Notice } from "@/components/ui/notice";
import { Panel } from "@/components/ui/panel";
import { SourceLabel } from "@/components/ui/source-label";
import { sameBits } from "@/lib/bits";
import { curatedModuleLabel } from "@/lib/module-machine";
import type { ChainTable } from "@/lib/use-chain-read";
import { packedRow } from "./bits";
import type { CuratedMatches } from "./curated-matches";
import { grouped, plural } from "./import-text";

const LINK =
  "rounded-chip text-ink underline decoration-graphite/50 underline-offset-2 hover:decoration-current";

function byteLength(hex: string): number {
  return (hex.length - 2) / 2;
}

/** Who made the circuit: its TapedOut author when the log was found, otherwise its owner now. */
function Credit({ module }: { module: CuratedModule }): ReactElement {
  return (
    <dl className="mt-2 grid gap-x-3 gap-y-1 text-meta sm:grid-cols-[max-content_minmax(0,1fr)]">
      <dt className="text-graphite">Processor</dt>
      <dd className="flex min-w-0 flex-wrap items-center gap-x-2">
        <span className="text-ink wrap-anywhere">{module.cpuName}</span>
        <HexValue
          value={module.cpu}
          label="processor address"
          href={X_LAYER.explorer.addressUrl(module.cpu)}
          size="sm"
        />
      </dd>
      {module.author ? (
        <>
          <dt className="text-graphite">Taped out by</dt>
          <dd className="flex min-w-0 flex-wrap items-center gap-x-2">
            <HexValue
              value={module.author.address}
              label="author address"
              href={X_LAYER.explorer.addressUrl(module.author.address)}
              size="sm"
            />
            <span className="text-graphite">
              at block{" "}
              <a
                href={X_LAYER.explorer.txUrl(module.author.tapeoutTx)}
                target="_blank"
                rel="noreferrer"
                className={cx(LINK, "font-mono")}
              >
                {grouped(module.author.tapeoutBlock)}
                <span className="sr-only">
                  {" "}
                  (tape-out transaction, opens in a new tab)
                </span>
              </a>
            </span>
          </dd>
        </>
      ) : (
        <>
          <dt className="text-graphite">Current owner</dt>
          <dd>
            <HexValue
              value={module.currentOwner}
              label="owner address"
              href={X_LAYER.explorer.addressUrl(module.currentOwner)}
              size="sm"
            />
          </dd>
        </>
      )}
    </dl>
  );
}

interface ComparisonProps {
  module: CuratedModule;
  table: ChainTable;
  rows: readonly TruthRow[];
  width: number;
  onRetry: () => void;
}

/**
 * The state of an X Layer comparison. A chain label appears only once X Layer has answered.
 * The board's narration covers the row on the switches; the settled verdict over every row
 * is announced here, once.
 */
function ComparisonStatus({
  module,
  table,
  rows,
  width,
  onRetry,
}: ComparisonProps): ReactElement | null {
  if (table.status === "idle") return null;

  if (table.status === "pending") {
    return (
      <p className="mt-3 flex flex-wrap items-center gap-2 text-meta text-graphite">
        <SourceLabel source="pending" size="sm" />
        Reading {plural(rows.length, "row")} of {curatedModuleLabel(module)}{" "}
        from X Layer
      </p>
    );
  }

  if (table.status === "error") {
    return (
      <div className="mt-3 space-y-2 text-meta">
        <SourceLabel source="unavailable" size="sm" />
        <p className="text-fault-ink">{table.message}</p>
        {table.retryable ? (
          <Button size="sm" onClick={onRetry}>
            Read X Layer again
          </Button>
        ) : null}
      </div>
    );
  }

  const differing = rows.filter((row) => {
    const answer = table.rows.find((evaluation) =>
      sameBits(evaluation.inputs, row.inputs),
    );
    return answer === undefined || !sameBits(answer.outputs, row.lowered);
  });
  const block = table.rows[0]?.blockNumber;
  const blockLink =
    block === undefined ? null : (
      <a
        href={X_LAYER.explorer.blockUrl(block)}
        target="_blank"
        rel="noreferrer"
        className={cx(LINK, "font-mono")}
      >
        {grouped(block)}
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
    );

  return (
    <div className="mt-3 space-y-1.5 text-meta">
      <SourceLabel source="CHAIN_REFERENCE" size="sm" />
      {differing.length === 0 ? (
        <output className="block text-pass-ink">
          X Layer returned the imported circuit&apos;s outputs on all{" "}
          {plural(rows.length, "row")}, read at block {blockLink}.
        </output>
      ) : (
        <output className="block text-fault-ink">
          X Layer disagrees on {plural(differing.length, "row")} (inputs{" "}
          {differing.map((row) => packedRow(row.index, width)).join(", ")}),
          read at block {blockLink}.
        </output>
      )}
    </div>
  );
}

interface MatchProps {
  module: CuratedModule;
  sameBytes: boolean;
  active: boolean;
  comparison: ReactNode;
  pending: boolean;
  onCompare: () => void;
  onStop: () => void;
}

function Match({
  module,
  sameBytes,
  active,
  comparison,
  pending,
  onCompare,
  onStop,
}: MatchProps): ReactElement {
  const title = curatedModuleLabel(module);
  const compareButton = useRef<HTMLButtonElement>(null);

  function stop(): void {
    onStop();
    // Stop comparing goes away with the comparison; the compare button stays.
    compareButton.current?.focus();
  }
  return (
    <li
      className={cx(
        "rounded-control border p-3",
        sameBytes ? "border-pass-ink/35 bg-pass/8" : "border-rule bg-paper",
      )}
    >
      {sameBytes ? (
        <p className="flex gap-2 font-medium text-ink">
          <IconPass size={18} className="mt-[3px] shrink-0 text-pass-ink" />
          <span className="min-w-0 wrap-anywhere">
            Byte-for-byte the same netlist as {title}
          </span>
        </p>
      ) : (
        <p className="text-ink wrap-anywhere">
          Same truth table as {title}, with different netlist bytes.
        </p>
      )}
      <Credit module={module} />
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          ref={compareButton}
          size="sm"
          variant={sameBytes ? "primary" : "secondary"}
          onClick={onCompare}
          loading={active && pending}
          loadingLabel="Reading X Layer"
        >
          Compare with X Layer reference
          <span className="sr-only"> {title}</span>
        </Button>
        <ButtonLink
          size="sm"
          variant="quiet"
          href={circuitPath(module.cpu, module.circuitId)}
        >
          Open module page
          <span className="sr-only"> for {title}</span>
        </ButtonLink>
        {active ? (
          <Button size="sm" variant="quiet" onClick={stop}>
            Stop comparing
          </Button>
        ) : null}
      </div>
      {active ? comparison : null}
    </li>
  );
}

interface NetlistIdentityProps {
  compiled: CompileResult;
  matches: CuratedMatches | null;
  rows: readonly TruthRow[];
  width: number;
  reference: CuratedModule | null;
  table: ChainTable;
  onCompare: (module: CuratedModule) => void;
  onStop: () => void;
}

/**
 * Compiles the import to TAP-02 bytes and looks for the same bytes, or the same truth
 * table, among the modules pinned from X Layer. That lookup is local; only "Compare with
 * X Layer reference" reads the chain, and its result is labelled as such.
 */
export function NetlistIdentity({
  compiled,
  matches,
  rows,
  width,
  reference,
  table,
  onCompare,
  onStop,
}: NetlistIdentityProps): ReactElement {
  return (
    <Panel
      title="Netlist check"
      titleAs="h3"
      description={
        <>
          Compiled in this browser and compared with the netlists of{" "}
          {plural(CURATED_MODULES.length, "module")} pinned from X Layer at
          block {grouped(CURATED_REGISTRY.pinnedAtBlock)} on{" "}
          <span className="whitespace-nowrap">{CURATED_REGISTRY.pinnedOn}</span>
          . This check reads nothing from the chain.
        </>
      }
    >
      {!compiled.ok ? (
        <Notice tone="fault" title="GateQuest couldn't compile this circuit.">
          {compiled.issues.map((issue) => issue.message).join(" ")}
        </Notice>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta">
            <span className="text-graphite">Compiled netlist</span>
            <HexValue
              value={compiled.bytes}
              label="compiled netlist"
              head={10}
              tail={8}
              size="sm"
            />
            <span className="text-graphite">
              {plural(byteLength(compiled.bytes), "byte")},{" "}
              {plural(compiled.nandCount, "NAND record")}
            </span>
          </div>

          {matches &&
          matches.sameBytes.length + matches.sameTable.length > 0 ? (
            <ul className="space-y-3">
              {[...matches.sameBytes, ...matches.sameTable].map((module) => {
                const active = reference?.key === module.key;
                return (
                  <Match
                    key={module.key}
                    module={module}
                    sameBytes={matches.sameBytes.includes(module)}
                    active={active}
                    pending={table.status === "pending"}
                    onCompare={() => onCompare(module)}
                    onStop={onStop}
                    comparison={
                      <ComparisonStatus
                        module={module}
                        table={table}
                        rows={rows}
                        width={width}
                        onRetry={() => onCompare(module)}
                      />
                    }
                  />
                );
              })}
            </ul>
          ) : (
            <p className="text-meta text-ink">
              No pinned module has this netlist or this truth table. Other
              circuits published on X Layer weren&apos;t checked.
            </p>
          )}
        </div>
      )}
    </Panel>
  );
}
