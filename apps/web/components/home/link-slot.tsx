import { getModule, MACHINES } from "@gatequest/content";
import { type Bit, indexToBits, packBits } from "@gatequest/tapeout";
import Link from "next/link";
import type { ReactElement, ReactNode } from "react";
import {
  formatBlock,
  sentenceCase,
  shortAddress,
} from "@/components/machine/format";
import { circuitPath } from "@/components/modules/circuit-target";
import { Button } from "@/components/ui/button";
import { IconSpinner } from "@/components/ui/icons";
import { Notice } from "@/components/ui/notice";
import { joinWords } from "@/lib/hints";
import {
  curatedModuleLabel,
  fitsMachine,
  type ModuleLink,
  type ModuleShape,
  rowsDiffering,
} from "@/lib/module-machine";
import type { ChainTable } from "@/lib/use-chain-read";
import type { BenchModule } from "./bench-modules";
import { plural } from "./format";
import { TrayChip } from "./module-tray";
import type { LinkedCircuit } from "./use-linked-circuit";

const MACHINE = MACHINES["loading-gate"];
const MACHINE_TAKES = `The loading gate takes a module with ${plural(MACHINE.inputs.length, "input")} and ${plural(MACHINE.outputs.length, "output")} that keeps no state`;

/** "3 inputs and 2 outputs, and keeps 4 bits of state" */
function shapeWords(shape: ModuleShape): string {
  const pins = `${plural(shape.nIn, "input")} and ${plural(shape.nOut, "output")}`;
  return shape.nState > 0
    ? `${pins}, and keeps ${plural(shape.nState, "bit")} of state`
    : pins;
}

function ModulePageLink({
  href,
  name,
}: {
  href: string;
  name: string;
}): ReactElement {
  return (
    <Link
      href={href}
      className="rounded-chip text-signal-hi-ink underline underline-offset-2"
    >
      Open module page<span className="sr-only"> for {name}</span>
    </Link>
  );
}

function Reading({ children }: { children: ReactNode }): ReactElement {
  return (
    <output className="mt-3 flex items-center gap-2 rounded-control border border-dashed border-caution-ink/55 bg-caution/8 px-3 py-2.5 text-meta text-caution-ink">
      <IconSpinner className="shrink-0" />
      <span>{children}</span>
    </output>
  );
}

/** X Layer's answers for every row, set against the table this browser worked out. */
function RowsCheck({
  table,
  truthTable,
  nIn,
  onRetry,
}: {
  table: ChainTable;
  truthTable: readonly (readonly Bit[])[];
  nIn: number;
  onRetry: () => void;
}): ReactElement | null {
  switch (table.status) {
    case "idle":
      return null;
    case "pending":
      return (
        <p className="mt-1 flex items-center gap-1.5 text-caution-ink">
          <IconSpinner size={14} className="shrink-0" />
          Reading all {2 ** nIn} rows on X Layer
        </p>
      );
    case "error":
      return (
        <div className="mt-1 space-y-1.5">
          <p className="text-fault-ink">
            X Layer did not answer the rows. {table.message}
          </p>
          {table.retryable ? (
            <Button size="sm" onClick={onRetry}>
              Read it again
            </Button>
          ) : null}
        </div>
      );
    case "done": {
      const block = table.rows[0]?.blockNumber;
      const at = block === undefined ? "" : ` at block ${formatBlock(block)}`;
      const differing = rowsDiffering(table.rows, truthTable);
      // Shown on the page from the start, and announced when the rows come back.
      return differing.length === 0 ? (
        <output className="block mt-1 text-pass-ink">
          X Layer answered all {table.rows.length} rows{at}, the same as this
          browser.
        </output>
      ) : (
        <output className="block mt-1 font-medium text-fault-ink">
          X Layer answers differently for inputs{" "}
          {joinWords(
            differing.map((index) => packBits(indexToBits(index, nIn))),
          )}
          {at}.
        </output>
      );
    }
  }
}

function LinkedEntry({
  entry,
  linked,
  installed,
  onInstall,
  onRetry,
}: {
  entry: BenchModule;
  linked: LinkedCircuit | null;
  installed: boolean;
  onInstall: (id: string | null) => void;
  onRetry: () => void;
}): ReactElement {
  const { origin } = entry;
  return (
    <div className="mt-3 flex items-center gap-3 rounded-panel border border-rule bg-tray p-1.5 pr-3 [--chip-scale:11px]">
      <div className="flex w-32 shrink-0">
        <TrayChip entry={entry} installed={installed} onInstall={onInstall} />
      </div>
      <div className="min-w-0 text-meta text-graphite">
        {origin.kind === "linked" ? (
          <>
            <p className="font-medium text-caution-ink">Unverified circuit</p>
            <p className="mt-0.5">
              Your link named it. It is not in GateQuest's curated list, so this
              browser works out its truth table from the netlist it read from X
              Layer.
            </p>
            {linked?.status === "read" ? (
              <RowsCheck
                table={linked.table}
                truthTable={entry.module.truthTable}
                nIn={origin.info.nIn}
                onRetry={onRetry}
              />
            ) : null}
          </>
        ) : (
          <p>Your link added this module to the tray.</p>
        )}
      </div>
    </div>
  );
}

interface LinkSlotProps {
  link: ModuleLink;
  linked: LinkedCircuit | null;
  /** The module the link put on the bench, once it can be installed. */
  entry: BenchModule | null;
  installed: boolean;
  onInstall: (id: string | null) => void;
  onRetry: () => void;
}

/**
 * What became of the page's link: the module it added, the read still under way, or why
 * nothing was installed. Renders nothing when there was no link.
 */
export function LinkSlot({
  link,
  linked,
  entry,
  installed,
  onInstall,
  onRetry,
}: LinkSlotProps): ReactElement | null {
  if (entry) {
    return (
      <LinkedEntry
        entry={entry}
        linked={linked}
        installed={installed}
        onInstall={onInstall}
        onRetry={onRetry}
      />
    );
  }

  switch (link.kind) {
    case "none":
      return null;
    case "invalid":
      return (
        <Notice tone="caution" title={link.message} className="mt-3">
          Install a module from the tray instead.
        </Notice>
      );
    case "curated": {
      const module = getModule(link.key);
      if (fitsMachine(MACHINE, module)) return null;
      const name = curatedModuleLabel(module);
      return (
        <Notice
          tone="info"
          title={`${name} has ${shapeWords(module)}.`}
          className="mt-3"
        >
          {MACHINE_TAKES}, so it stays out of the bay.{" "}
          <ModulePageLink
            href={circuitPath(module.cpu, module.circuitId)}
            name={name}
          />
        </Notice>
      );
    }
    case "circuit":
      return linked === null ? null : (
        <CircuitProgress link={link} linked={linked} onRetry={onRetry} />
      );
  }
}

function CircuitProgress({
  link,
  linked,
  onRetry,
}: {
  link: Extract<ModuleLink, { kind: "circuit" }>;
  linked: LinkedCircuit;
  onRetry: () => void;
}): ReactElement {
  const name = `circuit #${link.circuitId} on ${shortAddress(link.cpu)}`;
  const retry = (
    <Button size="sm" onClick={onRetry}>
      Read it again
    </Button>
  );
  const pageLink = (
    <ModulePageLink href={circuitPath(link.cpu, link.circuitId)} name={name} />
  );

  switch (linked.status) {
    case "reading":
      return <Reading>Reading {name} from X Layer</Reading>;
    case "failed":
      return (
        <Notice
          tone="fault"
          live
          title={`${sentenceCase(name)} could not be read from X Layer.`}
          action={linked.retryable ? retry : undefined}
          className="mt-3"
        >
          {linked.message}
        </Notice>
      );
    case "unregistered":
      return (
        <Notice
          tone="caution"
          live
          title={`${shortAddress(link.cpu)} is not a processor registered with TapeOut on X Layer.`}
          className="mt-3"
        >
          GateQuest only runs circuits from registered processors, so {name} was
          not read.
        </Notice>
      );
    case "unfit":
      return (
        <Notice
          tone="info"
          live
          title={`${sentenceCase(name)} has ${shapeWords(linked.info)}.`}
          className="mt-3"
        >
          {MACHINE_TAKES}, so it stays out of the bay. {pageLink}
        </Notice>
      );
    case "read":
      switch (linked.local.status) {
        case "failed":
          return (
            <Notice
              tone="fault"
              live
              title={`This browser couldn't work out the truth table of ${name}.`}
              action={linked.local.retryable ? retry : undefined}
              className="mt-3"
            >
              {linked.local.message} Without its own preview, GateQuest leaves
              it out of the bay. {pageLink}
            </Notice>
          );
        default:
          return <Reading>Reading the netlist of {name} from X Layer</Reading>;
      }
  }
}
