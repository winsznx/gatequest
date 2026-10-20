"use client";

import {
  type CuratedModule,
  getModule,
  MACHINES,
  MISSIONS,
  type Mission,
  type MissionId,
  toModuleBinding,
} from "@gatequest/content";
import {
  type Circuit,
  checkMission,
  evaluate,
  type MissionCheck,
  type Signal,
  truthTable,
  validate,
} from "@gatequest/logic";
import { type Bit, indexToBits } from "@gatequest/tapeout";
import { type ReactElement, useEffect, useRef, useState } from "react";
import {
  CircuitEditor,
  type CircuitEditorPalette,
} from "@/components/editor/circuit-editor";
import { useReducedMotion } from "@/components/machine/use-reduced-motion";
import { Button } from "@/components/ui/button";
import { ButtonLink } from "@/components/ui/button-link";
import { IconPass } from "@/components/ui/icons";
import { Notice } from "@/components/ui/notice";
import { toggleBit } from "@/lib/bits";
import {
  browserStore,
  canStore,
  type DraftLoad,
  exportFile,
  loadDraft,
  normalizeMissionDraft,
  saveDraft,
  storedDraftExists,
} from "@/lib/draft-storage";
import { failingRowHint, hintProgress } from "@/lib/hints";
import type { ChainTarget } from "@/lib/machine-state";
import {
  boardKey,
  compareRows,
  comparisonReceipt,
  layoutKey,
  localSource,
  type MachinePorts,
  machinePorts,
  partCount,
  referenceChain,
  referenceRead,
  replaceBoardCommand,
  workshopState,
} from "@/lib/mission-machine";
import { curatedModuleLabel } from "@/lib/module-machine";
import { useChainTable } from "@/lib/use-chain-read";
import { useCircuitHistory } from "@/lib/use-circuit-history";
import { CauseEffectStrip } from "./cause-effect-strip";
import { CompiledPanel } from "./compiled-panel";
import { downloadFile } from "./download";
import { DraftBar, type DraftSaving } from "./draft-bar";
import { HintsPanel } from "./hints-panel";
import { MissionSteps } from "./mission-steps";
import { ModuleCredit } from "./module-credit";
import { ReferencePanel } from "./reference-panel";
import { TruthTablePanel } from "./truth-table-panel";
import { useHydrated } from "./use-browser";
import {
  BOARD_CLASS,
  SCENE_CLASS,
  WorkshopLayout,
  type WorkshopTab,
} from "./workshop-layout";
import { WorkshopScene } from "./workshop-scene";

/** The success cycle steps through every case in about four seconds at most. */
const CYCLE_STEP_MS = 650;
const CYCLE_TOTAL_MS = 4000;

interface MissionSetup {
  mission: Mission;
  ports: MachinePorts;
  palette: CircuitEditorPalette;
  /** A published module with the mission's truth table, compared live on X Layer. */
  reference: CuratedModule | null;
  /** Published modules in the tray, credited where the learner meets them. */
  trayModules: CuratedModule[];
  next: Mission | null;
  starterLayout: string;
  solutionLayout: string;
}

function setupFor(mission: Mission): MissionSetup {
  const trayModules = mission.palette.moduleKeys.map(getModule);
  return {
    mission,
    ports: machinePorts(MACHINES[mission.machine]),
    palette: {
      nand: mission.palette.nand,
      modules: trayModules.map(toModuleBinding),
    },
    reference: mission.reference
      ? getModule(mission.reference.moduleKey)
      : null,
    trayModules,
    next:
      MISSIONS.find((candidate) => candidate.order === mission.order + 1) ??
      null,
    starterLayout: layoutKey(mission.starter),
    solutionLayout: layoutKey(mission.solution),
  };
}

const SETUPS: ReadonlyMap<MissionId, MissionSetup> = new Map(
  MISSIONS.map((mission) => [mission.id, setupFor(mission)]),
);

function setupById(id: MissionId): MissionSetup {
  const setup = SETUPS.get(id);
  if (setup === undefined) throw new RangeError(`There is no mission "${id}".`);
  return setup;
}

/** Reads the saved draft once, when the bench mounts in the browser. */
function openDraft(setup: MissionSetup, inBrowser: boolean): DraftLoad {
  if (!inBrowser) return { status: "none" };
  return loadDraft(browserStore("local"), setup.mission.id, (circuit) =>
    normalizeMissionDraft(circuit, {
      starter: setup.mission.starter,
      nand: setup.palette.nand,
      modules: setup.palette.modules,
    }),
  );
}

/** What the last write of the draft to this browser's storage did. */
type DraftWrite = "saved" | "failed" | "blocked";

const SAVING_FOR: Record<DraftWrite, DraftSaving> = {
  saved: "browser",
  failed: "failed",
  blocked: "blocked",
};

function referenceTarget(module: CuratedModule): ChainTarget {
  return {
    cpu: module.cpu,
    id: BigInt(module.circuitId),
    label: curatedModuleLabel(module),
  };
}

function firstError(circuit: Circuit): string | null {
  return (
    validate(circuit).find((issue) => issue.severity === "error")?.message ??
    null
  );
}

function errorNodeIds(circuit: Circuit): string[] {
  return validate(circuit)
    .filter((issue) => issue.severity === "error")
    .flatMap((issue) => issue.nodeIds ?? []);
}

function caseCount(count: number): string {
  return count === 1 ? "1 case" : `${count} cases`;
}

interface Run {
  key: string;
  check: MissionCheck;
}

interface Comparison {
  key: string;
  /** The draft's outputs per packed input when the comparison was asked for. */
  local: Signal[][];
}

interface BoardMessage {
  /** layoutKey of the board the message describes; it hides once the board changes. */
  layout: string;
  text: string;
}

function MissionBench({
  setup,
  inBrowser,
}: {
  setup: MissionSetup;
  inBrowser: boolean;
}): ReactElement {
  const { mission, ports, palette, reference, next } = setup;
  const machine = MACHINES[mission.machine];
  const [opened] = useState(() => openDraft(setup, inBrowser));
  const history = useCircuitHistory(
    opened.status === "loaded" ? opened.circuit : mission.starter,
  );
  const [bits, setBits] = useState<Bit[]>(() => ports.inputs.map(() => 0));
  const [tab, setTab] = useState<WorkshopTab>("wire");
  const [run, setRun] = useState<Run | null>(null);
  const [hints, setHints] = useState({ revealed: 0, solutionShown: false });
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [message, setMessage] = useState<BoardMessage | null>(null);
  const [lastWrite, setLastWrite] = useState<DraftWrite>("saved");
  /** True while the machine steps through every case; its narration waits for the last one. */
  const [cycling, setCycling] = useState(false);
  const chain = useChainTable();
  const reduceMotion = useReducedMotion();
  const cycleTimer = useRef<number | undefined>(undefined);
  const machineRef = useRef<HTMLDivElement>(null);
  /** The board this bench last wrote to storage. */
  const lastSaved = useRef<Circuit | null>(null);
  const completionTitle = useRef<HTMLSpanElement>(null);
  /** A passing run wants focus on the completion notice once it appears. */
  const focusCompletion = useRef(false);

  const circuit = history.circuit;
  const layout = layoutKey(circuit);
  const atStarter = layout === setup.starterLayout;

  // Next hides a visited route in <Activity> and runs this cleanup, so a cycle cut short
  // there does not leave the narration held when the route shows again.
  useEffect(
    () => () => {
      window.clearTimeout(cycleTimer.current);
      setCycling(false);
    },
    [],
  );

  // Mirrors the board into this browser's storage; the server-rendered bench never writes.
  // Next re-runs effects when it shows a hidden route again, and a board this bench already
  // wrote must not overwrite a newer draft another tab saved since.
  useEffect(() => {
    if (!inBrowser || lastSaved.current === circuit) return;
    lastSaved.current = circuit;
    const store = browserStore("local");
    const saved = saveDraft(store, mission.id, circuit, atStarter);
    setLastWrite(saved ? "saved" : canStore(store) ? "failed" : "blocked");
  }, [inBrowser, mission.id, circuit, atStarter]);

  const key = boardKey(circuit);
  const evaluation = evaluate(circuit, bits);
  const rows = truthTable(circuit);
  const check = run !== null && run.key === key ? run.check : null;
  const runOutdated = run !== null && run.key !== key;
  const comparisonCurrent = comparison !== null && comparison.key === key;
  const state = workshopState({
    ports,
    bits,
    evaluation,
    source: localSource(circuit),
    chain: reference
      ? referenceChain(
          referenceTarget(reference),
          referenceRead(chain.table, bits, comparisonCurrent),
        )
      : null,
  });
  const compared =
    chain.table.status === "done" && comparison
      ? compareRows(comparison.local, chain.table.rows)
      : [];
  const receipt =
    chain.table.status === "done"
      ? comparisonReceipt(chain.table.rows, chain.table.elapsedMs)
      : null;
  const progress = hintProgress(
    mission.hints,
    hints.revealed,
    hints.solutionShown,
  );
  const failed = check !== null && !check.passed;
  const failingHint = failed
    ? (failingRowHint(check, ports.inputs, ports.outputs) ??
      firstError(circuit))
    : null;
  const passing = check ? check.rows.filter((row) => row.pass).length : 0;

  function stopCycle(): void {
    window.clearTimeout(cycleTimer.current);
    setCycling(false);
  }

  function setInputs(next: Bit[]): void {
    stopCycle();
    setBits(next);
  }

  function toggleInput(index: number): void {
    stopCycle();
    setBits((current) => toggleBit(current, index));
  }

  /**
   * Steps the machine through every case and leaves it on the last one. The scene
   * announces only that last case, not each step on the way.
   */
  function playCycle(): void {
    stopCycle();
    setCycling(true);
    const total = mission.expected.length;
    const width = ports.inputs.length;
    const stepMs = Math.min(CYCLE_STEP_MS, Math.floor(CYCLE_TOTAL_MS / total));
    const show = (index: number): void => {
      setBits(indexToBits(index, width));
      if (index + 1 < total) {
        cycleTimer.current = window.setTimeout(() => show(index + 1), stepMs);
      } else {
        setCycling(false);
      }
    };
    show(0);
  }

  /**
   * The payoff is on the machine, and on a phone the scene sits above the tabs. Its
   * completion notice comes into view under the scene and takes focus, so the next key
   * press starts from what just happened instead of from a button now off screen.
   */
  function showCompletion(title: HTMLElement): void {
    const machine = machineRef.current;
    // Room above the sticky strip, which html's scroll padding reserves.
    const room =
      window.innerHeight -
      (Number.parseFloat(
        getComputedStyle(document.documentElement).scrollPaddingBottom,
      ) || 0);
    // Scene and notice together when they fit; on a short screen, the notice that has focus.
    const target =
      machine && machine.getBoundingClientRect().height <= room
        ? machine
        : (title.closest("[data-tone]") ?? title);
    target.scrollIntoView({
      block: "nearest",
      behavior: reduceMotion ? "auto" : "smooth",
    });
    title.focus({ preventScroll: true });
  }

  /** The completion notice's title, which takes focus once a passing run brings it in. */
  function completionTitleRef(title: HTMLSpanElement | null): void {
    completionTitle.current = title;
    if (title === null || !focusCompletion.current) return;
    focusCompletion.current = false;
    showCompletion(title);
  }

  function runAllCases(): void {
    const result = checkMission(circuit, mission.expected);
    setRun({ key, check: result });
    const width = ports.inputs.length;
    if (result.passed) {
      if (reduceMotion)
        setInputs(indexToBits(mission.expected.length - 1, width));
      else playCycle();
      if (completionTitle.current) showCompletion(completionTitle.current);
      else focusCompletion.current = true;
      return;
    }
    if (result.firstFailingIndex !== null) {
      setInputs(indexToBits(result.firstFailingIndex, width));
    }
  }

  function compare(): void {
    if (reference === null) return;
    const width = reference.nIn;
    setComparison({ key, local: rows.map((row) => [...row.outputs]) });
    chain.request(
      { cpu: reference.cpu, id: BigInt(reference.circuitId) },
      Array.from({ length: 2 ** width }, (_, index) =>
        indexToBits(index, width),
      ),
      reference.nOut,
    );
    setTab("xlayer");
  }

  function replaceBoard(target: Circuit, text: string): void {
    const command = replaceBoardCommand(circuit, target);
    if (command === null) return;
    history.dispatch(command);
    setMessage({ layout: layoutKey(target), text });
  }

  function loadSolution(): void {
    replaceBoard(
      mission.solution,
      "The worked solution is on the board. Undo puts your circuit back.",
    );
    setTab("wire");
  }

  const completion = check?.passed ? (
    <Notice
      tone="pass"
      live
      title={
        <span ref={completionTitleRef} tabIndex={-1} className="rounded-chip">
          All {caseCount(check.rows.length)} pass.
        </span>
      }
      action={
        <>
          {next ? (
            <ButtonLink href={`/play/${next.id}`} variant="primary">
              Next mission: {next.title}
            </ButtonLink>
          ) : (
            <>
              <ButtonLink href="/modules" variant="primary">
                Browse published modules
              </ButtonLink>
              <ButtonLink href="/import">
                Import a CircuitVerse circuit
              </ButtonLink>
            </>
          )}
          {reference ? (
            <Button onClick={compare}>Compare with X Layer reference</Button>
          ) : null}
        </>
      }
    >
      Your {machine.title.toLowerCase()} does what the mission asks in every
      case, worked out in this browser.
      {next ? null : " That was the last mission."}
    </Notice>
  ) : null;

  const header = (
    <header className="page-width flex flex-wrap items-end justify-between gap-x-8 gap-y-3 pt-5 pb-4">
      <div className="min-w-0 max-w-measure">
        <h1 className="text-h1">{mission.title}</h1>
        <p className="mt-1 text-graphite">{mission.summary}</p>
      </div>
      <MissionSteps current={mission.id} />
    </header>
  );

  const scene = (
    <div className="space-y-5">
      <div ref={machineRef} className="scroll-mt-4 space-y-4">
        <WorkshopScene
          machine={mission.machine}
          state={state}
          onToggleInput={toggleInput}
          bay={{ kind: "draft", gateCount: partCount(circuit) }}
          announce={!cycling}
          className={SCENE_CLASS}
        />
        {completion}
      </div>
      <section aria-labelledby="mission-brief" className="max-w-measure">
        <h2 id="mission-brief" className="text-h3">
          Mission brief
        </h2>
        <p className="mt-1 text-graphite">{mission.brief}</p>
      </section>
      {setup.trayModules.map((module) => (
        <section
          key={module.key}
          aria-labelledby={`tray-${module.key}`}
          className="max-w-measure space-y-2"
        >
          <h2 id={`tray-${module.key}`} className="text-h3">
            The {module.label} module in your tray
          </h2>
          <p className="text-meta text-graphite">
            Published on X Layer from the address below. Your board uses a copy
            of its truth table read from X Layer, so the machine runs as a local
            preview.
          </p>
          <ModuleCredit module={module} />
        </section>
      ))}
    </div>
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
        palette={palette}
        lockedNodeIds={mission.lockedNodeIds}
        highlightNodeIds={failed ? errorNodeIds(circuit) : []}
      />
      <DraftBar
        saving={SAVING_FOR[lastWrite]}
        resetLabel="Reset to starter"
        canReset={!atStarter}
        onReset={() =>
          replaceBoard(
            mission.starter,
            "Board reset to the starter. Undo puts your circuit back.",
          )
        }
        onDownload={() =>
          downloadFile(exportFile(mission.title, circuit, new Date()))
        }
        message={message?.layout === layout ? message.text : null}
        notice={
          opened.status === "unreadable" && atStarter ? (
            <Notice
              tone="caution"
              title="The draft saved for this mission could not be read."
            >
              It was cleared, so the board starts from the starter.
            </Notice>
          ) : undefined
        }
      />
    </div>
  );

  const test = (
    <>
      <TruthTablePanel
        inputs={ports.inputs}
        outputs={ports.outputs}
        rows={rows}
        expected={mission.expected}
        check={check}
        bits={bits}
        onSetInputs={setInputs}
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Button variant="primary" onClick={runAllCases}>
            Run all cases
          </Button>
          {runOutdated ? (
            <p className="text-meta text-graphite">
              You changed the circuit after the last run.
            </p>
          ) : null}
          {check?.passed ? (
            <p className="flex items-center gap-1.5 text-meta font-medium text-pass-ink">
              <IconPass className="shrink-0" />
              All {caseCount(check.rows.length)} pass.
            </p>
          ) : null}
        </div>
        {failed ? (
          <Notice
            tone="caution"
            live
            title={`${passing} of ${caseCount(check.rows.length)} pass.`}
          >
            {failingHint}
          </Notice>
        ) : null}
      </TruthTablePanel>
      <HintsPanel
        progress={progress}
        solutionOnBoard={layout === setup.solutionLayout}
        onReveal={() =>
          setHints((current) => ({
            ...current,
            revealed: current.revealed + 1,
          }))
        }
        onShowSolution={() =>
          setHints((current) => ({ ...current, solutionShown: true }))
        }
        onLoadSolution={loadSolution}
      />
    </>
  );

  const xlayer = reference ? (
    <ReferencePanel
      module={reference}
      table={chain.table}
      compared={compared}
      receipt={receipt}
      outdated={comparison !== null && !comparisonCurrent}
      inputs={ports.inputs}
      outputs={ports.outputs}
      onCompare={compare}
      onCancel={chain.cancel}
    />
  ) : (
    <CompiledPanel circuit={circuit} noun="composition">
      <p className="text-meta text-graphite">
        GateQuest has not published any parent circuit on X Layer yet, so this
        machine has no X Layer reference to compare with.
      </p>
    </CompiledPanel>
  );

  return (
    <WorkshopLayout
      header={header}
      scene={scene}
      board={board}
      test={test}
      xlayer={xlayer}
      strip={<CauseEffectStrip state={state} />}
      tab={tab}
      onTabChange={setTab}
    />
  );
}

/** Which board the bench opened with: unknown until the browser can be asked. */
type Opening = "server" | "starter" | "draft";

/**
 * A mission's workshop. The server and the hydration pass render the starter board.
 * Once the browser can be asked, a stored draft gets a fresh bench, so the machine never
 * animates from the starter to the draft on load; without one, the hydrated bench stays.
 * The answer is kept once found, so writing a first draft never remounts the bench.
 */
export function MissionWorkshop({
  missionId,
}: {
  missionId: MissionId;
}): ReactElement {
  const inBrowser = useHydrated();
  const [opening, setOpening] = useState<Opening>("server");
  if (inBrowser && opening === "server") {
    setOpening(
      storedDraftExists(browserStore("local"), missionId) ? "draft" : "starter",
    );
  }
  return (
    <MissionBench
      key={opening === "draft" ? "draft" : "starter"}
      setup={setupById(missionId)}
      inBrowser={inBrowser}
    />
  );
}
