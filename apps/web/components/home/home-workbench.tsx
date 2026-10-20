"use client";

import { getModule, MACHINES } from "@gatequest/content";
import type { Bit } from "@gatequest/tapeout";
import { type ReactElement, type ReactNode, useState } from "react";
import { LoadingGateScene } from "@/components/machine/loading-gate-scene";
import type { BayContents } from "@/components/machine/types";
import { Button } from "@/components/ui/button";
import { toggleBit } from "@/lib/bits";
import { currentChainRead } from "@/lib/machine-state";
import {
  fitsMachine,
  loadingGateFit,
  type ModuleLink,
  moduleMachineState,
  moduleRef,
  tableRowRead,
} from "@/lib/module-machine";
import { useChainRead } from "@/lib/use-chain-read";
import {
  type BenchModule,
  curatedBenchModule,
  curatedId,
  LINKED_ID,
  linkedBenchModule,
  TRAY_KEYS,
} from "./bench-modules";
import { CauseStrip } from "./cause-strip";
import { LinkSlot } from "./link-slot";
import { ModuleDetails } from "./module-details";
import { ModuleTray } from "./module-tray";
import { useLinkedCircuit } from "./use-linked-circuit";

const MACHINE = MACHINES["loading-gate"];
const TRAY: readonly BenchModule[] = TRAY_KEYS.map((key) =>
  curatedBenchModule(getModule(key)),
);

/** A curated module the link asks for, when it fits the gate and the tray does not hold it. */
function curatedFromLink(link: ModuleLink): BenchModule | null {
  if (link.kind !== "curated") return null;
  const module = getModule(link.key);
  if (!fitsMachine(MACHINE, module)) return null;
  const entry = curatedBenchModule(module);
  return TRAY.some((tray) => tray.id === entry.id) ? null : entry;
}

/** A link preinstalls what it names. A linked circuit goes in once this browser has its truth table. */
function selectionFromLink(link: ModuleLink): string | null {
  switch (link.kind) {
    case "circuit":
      return LINKED_ID;
    case "curated":
      return fitsMachine(MACHINE, getModule(link.key))
        ? curatedId(link.key)
        : null;
    default:
      return null;
  }
}

interface HomeWorkbenchProps {
  /** The page's heading and lead, laid out beside the machine. */
  intro: ReactNode;
  link: ModuleLink;
}

/**
 * The loading gate with an empty logic bay and a tray of published modules. Toggles and
 * installs drive a local preview at once and ask X Layer for the same inputs; the gate
 * follows X Layer's answer once it arrives.
 */
export function HomeWorkbench({
  intro,
  link,
}: HomeWorkbenchProps): ReactElement {
  const target =
    link.kind === "circuit"
      ? { cpu: link.cpu, circuitId: link.circuitId }
      : null;
  const { linked, retry: retryLink } = useLinkedCircuit(target, MACHINE);
  const chain = useChainRead();
  const [inputs, setInputs] = useState(() => MACHINE.inputs.map((): Bit => 0));
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    selectionFromLink(link),
  );

  const linkedRead = linked?.status === "read" ? linked : null;
  const localTable =
    linkedRead?.local.status === "done" ? linkedRead.local.truthTable : null;
  const extra =
    target && linkedRead && localTable
      ? linkedBenchModule(target, linkedRead.info, linkedRead.owner, localTable)
      : curatedFromLink(link);
  const bench = extra ? [...TRAY, extra] : TRAY;
  const installed = bench.find((entry) => entry.id === selectedId) ?? null;

  // X Layer answered every row of the linked circuit when the link opened, so until a
  // toggle asks again, the answer for the inputs on screen is that row. The preview it is
  // compared with comes from this browser's own evaluation of the netlist.
  const linkedRows =
    linkedRead?.table.status === "done" ? linkedRead.table : null;
  const read =
    installed?.id === LINKED_ID && linkedRows && chain.read.status === "idle"
      ? tableRowRead(linkedRows.rows, inputs, linkedRows.elapsedMs)
      : chain.read;
  const state = moduleMachineState({
    machine: MACHINE,
    inputs,
    module: installed?.module ?? null,
    read,
  });
  const bay: BayContents = installed
    ? { kind: "module", chip: installed.chip }
    : { kind: "empty" };

  function ask(entry: BenchModule, bits: readonly Bit[]): void {
    chain.request(moduleRef(entry.module), bits, entry.module.nOut);
  }

  function install(id: string | null): void {
    chain.cancel();
    setSelectedId(id);
    const next = bench.find((entry) => entry.id === id);
    if (next) ask(next, inputs);
  }

  function toggleInput(index: number): void {
    const next = toggleBit(inputs, index);
    setInputs(next);
    if (installed) ask(installed, next);
  }

  // Pressing the bay steps through empty, then each module on the bench, then empty again.
  const cycle = [null, ...bench];
  const nextInBay =
    cycle[(cycle.indexOf(installed) + 1) % cycle.length] ?? null;
  const bayActionLabel = nextInBay
    ? `Press to install ${nextInBay.module.label}`
    : "Press to empty the bay";

  function cycleBay(): void {
    install(nextInBay?.id ?? null);
  }

  // One button for every state of the read, so the one a keyboard user pressed keeps focus.
  const current = currentChainRead(state);
  const action = installed ? (
    <Button
      size="sm"
      variant={current.status === "idle" ? "primary" : "secondary"}
      loading={current.status === "pending"}
      loadingLabel="Checking on X Layer"
      onClick={() => ask(installed, inputs)}
    >
      {current.status === "idle"
        ? "Check on X Layer"
        : current.status === "error" && current.retryable
          ? "Retry"
          : "Check again"}
    </Button>
  ) : null;

  // Below lg the tray comes before the machine, beside the intro from md, so a tablet's
  // first screen shows both where modules come from and the sensor switches; from lg the
  // grid places each part by its own column and row.
  return (
    <div className="page-width grid gap-3 pt-3 pb-12 sm:gap-4 sm:pt-4 md:grid-cols-2 md:gap-6 md:pt-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,8fr)] lg:grid-rows-[auto_auto_1fr] lg:gap-x-12 lg:pt-10 lg:pb-16">
      <div className="lg:col-start-1 lg:row-start-1">{intro}</div>

      <ModuleTray
        modules={TRAY}
        installedId={installed?.id ?? null}
        onInstall={install}
        linkSlot={
          <LinkSlot
            link={link}
            linked={linked}
            entry={extra}
            installed={extra !== null && installed?.id === extra.id}
            onInstall={install}
            onRetry={retryLink}
          />
        }
        fit={installed ? loadingGateFit(installed.module.truthTable) : null}
        className="lg:col-start-1 lg:row-start-2"
      />

      <div className="flex min-w-0 flex-col gap-2 md:col-span-2 lg:col-span-1 lg:col-start-2 lg:row-span-3 lg:row-start-1 lg:self-start">
        <LoadingGateScene
          state={state}
          onToggleInput={toggleInput}
          bay={bay}
          onBayActivate={cycleBay}
          bayActionLabel={bayActionLabel}
        />
        <CauseStrip
          state={state}
          action={action}
          className="sticky bottom-0 z-10 -mx-4 border-y border-rule px-4 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] md:-mx-6 md:px-6 lg:static lg:mx-0 lg:rounded-control lg:border lg:px-4 lg:pt-3 lg:pb-3"
        />
      </div>

      <ModuleDetails
        entry={installed}
        state={state}
        className="md:col-span-2 lg:col-span-1 lg:col-start-1 lg:row-start-3 lg:self-start"
      />
    </div>
  );
}
