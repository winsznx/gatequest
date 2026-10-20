"use client";

import { MISSIONS } from "@gatequest/content";
import { type Circuit, evaluate, truthTable } from "@gatequest/logic";
import type { Bit } from "@gatequest/tapeout";
import { type ReactElement, useState, useSyncExternalStore } from "react";
import { CircuitEditor } from "@/components/editor/circuit-editor";
import { ButtonLink } from "@/components/ui/button-link";
import { Notice } from "@/components/ui/notice";
import { Panel } from "@/components/ui/panel";
import { toggleBit } from "@/lib/bits";
import {
  browserStore,
  exportFile,
  type FreeCircuit,
  parseFreeCircuit,
  readFreeCircuitRaw,
} from "@/lib/draft-storage";
import {
  circuitPorts,
  fitBits,
  layoutKey,
  localSource,
  partCount,
  replaceBoardCommand,
  workshopState,
} from "@/lib/mission-machine";
import { useCircuitHistory } from "@/lib/use-circuit-history";
import { CauseEffectStrip } from "./cause-effect-strip";
import { CompiledPanel } from "./compiled-panel";
import { downloadFile } from "./download";
import { DraftBar } from "./draft-bar";
import { TruthTablePanel } from "./truth-table-panel";
import { useHydrated } from "./use-browser";
import {
  BOARD_CLASS,
  SCENE_CLASS,
  WorkshopLayout,
  type WorkshopTab,
} from "./workshop-layout";
import { WorkshopScene } from "./workshop-scene";

const FREE_PALETTE = { nand: true, modules: [] };

const stayIdle = (): void => undefined;

/** The import page writes the hand-off before navigating here; nothing changes it while this page is open. */
function subscribeToNothing(): () => void {
  return stayIdle;
}

function readHandOff(): string | null {
  return readFreeCircuitRaw(browserStore("session"));
}

function nothingOnServer(): null {
  return null;
}

function terminalIds(circuit: Circuit): string[] {
  return circuit.nodes
    .filter((node) => node.kind === "INPUT" || node.kind === "OUTPUT")
    .map((node) => node.id);
}

interface BoardMessage {
  layout: string;
  text: string;
}

function FreeBench({ free }: { free: FreeCircuit }): ReactElement {
  const imported = free.circuit;
  const history = useCircuitHistory(imported);
  const circuit = history.circuit;
  const ports = circuitPorts(circuit);
  const [switches, setSwitches] = useState<Bit[]>([]);
  const [tab, setTab] = useState<WorkshopTab>("wire");
  const [message, setMessage] = useState<BoardMessage | null>(null);

  const bits = fitBits(switches, ports.inputs.length);
  const evaluation = evaluate(circuit, bits);
  const layout = layoutKey(circuit);
  const atImport = layout === layoutKey(imported);
  const state = workshopState({
    ports,
    bits,
    evaluation,
    source: localSource(circuit),
    chain: null,
  });

  function resetBoard(): void {
    const command = replaceBoardCommand(circuit, imported);
    if (command === null) return;
    history.dispatch(command);
    setMessage({
      layout: layoutKey(imported),
      text: "Board reset to the imported circuit. Undo puts your changes back.",
    });
  }

  const header = (
    <header className="page-width flex flex-wrap items-end justify-between gap-x-8 gap-y-3 pt-5 pb-4">
      <div className="min-w-0 max-w-measure">
        <h1 className="text-h1">Free play</h1>
        <p className="mt-1 text-graphite">
          <span className="break-all text-ink">{free.origin.fileName}</span>,
          circuit <span className="text-ink">{free.origin.scopeName}</span>,
          imported from CircuitVerse as NAND gates. It runs in this browser.
        </p>
      </div>
      <ButtonLink href="/import">Import another circuit</ButtonLink>
    </header>
  );

  const scene = (
    <WorkshopScene
      machine="signal-board"
      state={state}
      onToggleInput={(index) => setSwitches(toggleBit(bits, index))}
      bay={{ kind: "draft", gateCount: partCount(circuit) }}
      className={SCENE_CLASS}
    />
  );

  const board = (
    <div className="space-y-3">
      <CircuitEditor
        className={BOARD_CLASS}
        circuit={circuit}
        evaluation={evaluation}
        onCommand={history.dispatch}
        onUndo={history.undo}
        onRedo={history.redo}
        canUndo={history.canUndo}
        canRedo={history.canRedo}
        palette={FREE_PALETTE}
        lockedNodeIds={terminalIds(circuit)}
      />
      <DraftBar
        saving="not-saved"
        resetLabel="Reset to the imported circuit"
        canReset={!atImport}
        onReset={resetBoard}
        onDownload={() =>
          downloadFile(
            exportFile(
              `Free play ${free.origin.scopeName}`,
              circuit,
              new Date(),
            ),
          )
        }
        message={message?.layout === layout ? message.text : null}
      />
    </div>
  );

  const test = (
    <TruthTablePanel
      inputs={ports.inputs}
      outputs={ports.outputs}
      rows={truthTable(circuit)}
      expected={null}
      check={null}
      bits={bits}
      onSetInputs={setSwitches}
    />
  );

  return (
    <WorkshopLayout
      header={header}
      scene={scene}
      board={board}
      test={test}
      xlayer={<CompiledPanel circuit={circuit} noun="circuit" />}
      strip={<CauseEffectStrip state={state} />}
      tab={tab}
      onTabChange={setTab}
    />
  );
}

function NothingImported({
  unreadable,
}: {
  unreadable: boolean;
}): ReactElement {
  return (
    <div className="page-width py-10 md:py-14">
      <div className="max-w-measure">
        <h1 className="text-h1">Free play</h1>
        <p className="mt-2 text-graphite">
          Free play runs a circuit you imported from CircuitVerse on a signal
          board: one switch per input, one lamp per output.
        </p>
      </div>
      <div className="mt-8 grid max-w-3xl gap-4 md:grid-cols-2">
        <Panel title="Bring a circuit">
          {unreadable ? (
            <Notice
              tone="caution"
              title="The imported circuit could not be read."
              className="mb-4"
            >
              Import the file again to play with it here.
            </Notice>
          ) : (
            <p className="text-graphite">
              No circuit is waiting in this tab. Import a CircuitVerse .cv file
              and it opens here.
            </p>
          )}
          <ButtonLink href="/import" variant="primary" className="mt-4">
            Import a CircuitVerse circuit
          </ButtonLink>
        </Panel>
        <Panel title="Or start a mission">
          <ul className="space-y-2">
            {MISSIONS.map((mission) => (
              <li key={mission.id}>
                <ButtonLink
                  href={`/play/${mission.id}`}
                  variant="quiet"
                  className="-ml-3"
                >
                  {mission.order}. {mission.title}
                </ButtonLink>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </div>
  );
}

/**
 * /play/free. The import page leaves its circuit in this tab's sessionStorage; this reads
 * it once the browser can be asked, and shows the way to the importer when there is none.
 */
export function FreeWorkshop(): ReactElement {
  const inBrowser = useHydrated();
  const raw = useSyncExternalStore(
    subscribeToNothing,
    readHandOff,
    nothingOnServer,
  );

  if (!inBrowser) {
    return (
      <div className="page-width py-10" aria-busy="true">
        <h1 className="text-h1">Free play</h1>
        <p className="mt-2 text-graphite">Opening your imported circuit.</p>
      </div>
    );
  }

  const load = parseFreeCircuit(raw);
  if (load.status !== "loaded") {
    return <NothingImported unreadable={load.status === "unreadable"} />;
  }
  return <FreeBench key={raw} free={load.free} />;
}
