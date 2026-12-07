"use client";

import {
  type CuratedModule,
  findSeededComposition,
  getModule,
  MACHINES,
  MISSIONS,
  type Mission,
  type MissionId,
  resolveCuratedCircuit,
  SEED_HOST,
  type SeededComposition,
  toModuleBinding,
} from "@gatequest/content";
import {
  type Circuit,
  checkMission,
  compile,
  evaluate,
  type MissionCheck,
  type SequentialRow,
  type Signal,
  sequentialRows,
  truthTable,
  validate,
  verifyCompiled,
} from "@gatequest/logic";
import {
  type Bit,
  type CircuitRef,
  indexToBits,
  type TapeoutConfirmation,
  type TapeoutQuote,
} from "@gatequest/tapeout";
import {
  type ReactElement,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import {
  AssignmentBanner,
  AssignmentPanel,
} from "@/components/classroom/assignment-panel";
import {
  CircuitEditor,
  type CircuitEditorPalette,
} from "@/components/editor/circuit-editor";
import type { BayContents } from "@/components/machine/types";
import { useReducedMotion } from "@/components/machine/use-reduced-motion";
import { PublishEntry } from "@/components/publish/publish-entry";
import {
  PublishWizard,
  processorPhrase,
} from "@/components/publish/publish-wizard";
import { Button } from "@/components/ui/button";
import { ButtonLink } from "@/components/ui/button-link";
import { truncateMiddle } from "@/components/ui/format-hex";
import { IconPass } from "@/components/ui/icons";
import { Notice } from "@/components/ui/notice";
import { toggleBit } from "@/lib/bits";
import { recordAssignedRun } from "@/lib/classroom-store";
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
  type ChainRun,
  chainRunState,
  compareRows,
  comparisonReceipt,
  layoutKey,
  localSource,
  type MachinePorts,
  machinePorts,
  partCounts,
  previewTable,
  referenceChain,
  referenceRead,
  replaceBoardCommand,
  settledTable,
  workshopState,
} from "@/lib/mission-machine";
import { curatedModuleLabel } from "@/lib/module-machine";
import {
  type Configured,
  PUBLISH_NETWORK,
  PUBLISHING,
  type PublishTarget,
} from "@/lib/publish-config";
import { sentTapeout, tapeoutFlow } from "@/lib/tapeout-flow";
import {
  useChainRead,
  useChainSteps,
  useChainTable,
} from "@/lib/use-chain-read";
import { useCircuitHistory } from "@/lib/use-circuit-history";
import { usePublish } from "@/lib/use-publish";
import { CauseEffectStrip } from "./cause-effect-strip";
import { ChainRunBar } from "./chain-run-bar";
import { type CompiledCircuit, CompiledPanel } from "./compiled-panel";
import { downloadFile } from "./download";
import { DraftBar, type DraftSaving } from "./draft-bar";
import { HintsPanel } from "./hints-panel";
import { MEMORY_LAYOUT, MemoryPanel, stepRows } from "./memory-panel";
import { MissionSteps } from "./mission-steps";
import { ModuleCredit } from "./module-credit";
import { ReferencePanel } from "./reference-panel";
import { SeededRunPanel } from "./seeded-run-panel";
import { TruthTablePanel } from "./truth-table-panel";
import { useHydrated } from "./use-browser";
import { type PassedSeed, useSeededParent } from "./use-seeded-parent";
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

/** Where this build publishes, as the publish entry takes it; null only when a test build sets no processor. */
const ENTRY_TARGET: Configured<PublishTarget> | null = !PUBLISHING.ok
  ? PUBLISHING
  : PUBLISHING.value.target === null
    ? null
    : { ok: true, value: PUBLISHING.value.target };

/** The processor a publish goes to, as a sentence names it. */
const ENTRY_PROCESSOR =
  ENTRY_TARGET?.ok && ENTRY_TARGET.value.name === null
    ? "the test processor"
    : processorPhrase(ENTRY_TARGET?.ok ? ENTRY_TARGET.value.name : null, null);

/** A board that compiled and whose bytes reproduce it on every row, ready to publish; null otherwise. */
function publishableBoard(circuit: Circuit): CompiledCircuit | null {
  const compiled = compile(circuit);
  if (!compiled.ok) return null;
  return verifyCompiled(circuit, compiled, resolveCuratedCircuit).equivalent
    ? compiled
    : null;
}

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
  /** Whether the board is a REF composition the learner can publish from their wallet. */
  publishable: boolean;
  /** The parent the GateQuest team published for this mission, once it is pinned. */
  seed: SeededComposition | null;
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
    publishable: mission.composition !== null,
    seed: mission.seeded
      ? findSeededComposition(mission.seeded.compositionKey)
      : null,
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

/** The pinned name of the processor a parent lives on, when it is the seed host. */
function processorNameOf(ref: CircuitRef): { cpuName?: string } {
  return ref.cpu.toLowerCase() === SEED_HOST.cpu.toLowerCase()
    ? { cpuName: SEED_HOST.name }
    : {};
}

function sameRef(a: CircuitRef, b: CircuitRef): boolean {
  return a.cpu.toLowerCase() === b.cpu.toLowerCase() && a.id === b.id;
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

interface MemoryComparison {
  key: string;
  /** The board's next state per (state, inputs) row when the comparison was asked for. */
  rows: SequentialRow[];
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
  const { mission, ports, palette, reference, next, seed } = setup;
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
  /** step() of the published LATCH circuit, for a mission with memory. */
  const steps = useChainSteps();
  const [memoryComparison, setMemoryComparison] =
    useState<MemoryComparison | null>(null);
  /** Beats stepped since the bench opened; the stored bit lives only in this browser. */
  const [beats, setBeats] = useState(0);
  /** One eval per switch change while a published parent drives the machine. */
  const evalRead = useChainRead();
  const publish = usePublish<TapeoutQuote, TapeoutConfirmation>();
  const [wizardOpen, setWizardOpen] = useState(false);
  /** The published parent the machine runs on instead of the draft, or null. */
  const [runOn, setRunOn] = useState<ChainRun | null>(null);
  const seeded = useSeededParent(seed, {
    nIn: ports.inputs.length,
    nOut: ports.outputs.length,
  });
  const reduceMotion = useReducedMotion();
  const cycleTimer = useRef<number | undefined>(undefined);
  const machineRef = useRef<HTMLDivElement>(null);
  const xlayerRef = useRef<HTMLDivElement>(null);
  /** The board this bench last wrote to storage. */
  const lastSaved = useRef<Circuit | null>(null);
  const completionTitle = useRef<HTMLSpanElement>(null);
  /** A passing run wants focus on the completion notice once it appears. */
  const focusCompletion = useRef(false);
  /** The publish wizard closed, so focus goes back to the publish entry that opened it. */
  const focusEntry = useRef(false);
  /** A chain run just started, so the machine comes into view and its bar takes focus. */
  const revealRun = useRef(false);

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
  const publishable = setup.publishable ? publishableBoard(circuit) : null;
  const check = run !== null && run.key === key ? run.check : null;
  const runOutdated = run !== null && run.key !== key;
  const comparisonCurrent = comparison !== null && comparison.key === key;
  const state = runOn
    ? chainRunState({ ports, bits, run: runOn, read: evalRead.read })
    : workshopState({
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
  const bay: BayContents = runOn
    ? {
        kind: "module",
        chip: {
          label: "Parent",
          circuitId: String(runOn.ref.id),
          cpu: runOn.ref.cpu,
          nIn: ports.inputs.length,
          nOut: ports.outputs.length,
          ...processorNameOf(runOn.ref),
        },
      }
    : { kind: "draft", ...partCounts(circuit) };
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

  /** Moves the switches; while a published parent drives the machine, X Layer evaluates it too. */
  function applyBits(next: Bit[]): void {
    setBits(next);
    if (runOn) evalRead.request(runOn.ref, next, ports.outputs.length);
  }

  function setInputs(next: Bit[]): void {
    stopCycle();
    applyBits(next);
  }

  function toggleInput(index: number): void {
    stopCycle();
    applyBits(toggleBit(bits, index));
  }

  function enterRun(next: ChainRun): void {
    stopCycle();
    revealRun.current = true;
    setRunOn(next);
    evalRead.request(next.ref, bits, ports.outputs.length);
  }

  /**
   * X Layer drives the machine now, so the machine is what to look at: it comes into view, lamps
   * and switches together where they fit, and the bar's button takes focus without scrolling.
   */
  function showRun(button: HTMLButtonElement): void {
    if (!revealRun.current) return;
    revealRun.current = false;
    reveal(button, button.parentElement ?? button);
  }

  function leaveRun(): void {
    stopCycle();
    evalRead.cancel();
    setRunOn(null);
    // The control that ran this is going away; the machine's first switch is where to go next.
    machineRef.current
      ?.querySelector<HTMLElement>('[role="switch"]')
      ?.focus({ preventScroll: true });
  }

  function closeWizard(): void {
    focusEntry.current = true;
    setWizardOpen(false);
  }

  /** Whether the publish entry, mounting after the wizard closed, should take focus. */
  function claimEntryFocus(): boolean {
    if (!focusEntry.current) return false;
    focusEntry.current = false;
    return true;
  }

  /** The tape-out of the board on screen, for the processor this build publishes to. */
  function boardFlow(
    compiled: CompiledCircuit,
  ): ReturnType<typeof tapeoutFlow> | null {
    if (!PUBLISHING.ok || PUBLISHING.value.target === null) return null;
    const expectedTruthTable = settledTable(rows);
    if (expectedTruthTable === null) return null;
    return tapeoutFlow(
      {
        cpu: PUBLISHING.value.target.cpu,
        netlist: compiled.netlist,
        expectedTruthTable,
      },
      PUBLISHING.value.rpc,
    );
  }

  /** Publishes the board on screen: the wizard quotes it for the wallet the learner picks. */
  function startPublish(compiled: CompiledCircuit): void {
    const flow = boardFlow(compiled);
    if (flow === null) return;
    publish.start(flow);
    setWizardOpen(true);
  }

  /**
   * A tape-out of this board that this browser sent before a reload is checked on X Layer as the
   * workshop shows, before it offers to publish the same board again. Next runs this again when it
   * shows a hidden route.
   */
  const pickUpTapeout = useEffectEvent((): void => {
    if (publishable === null || !PUBLISHING.ok) return;
    const target = PUBLISHING.value.target;
    const flow = boardFlow(publishable);
    if (target === null || flow === null) return;
    const sent = sentTapeout(browserStore("local"), {
      network: PUBLISH_NETWORK,
      cpu: target.cpu,
      digest: publishable.digest,
    });
    if (sent !== null) publish.restore(flow, sent);
  });
  useEffect(() => {
    pickUpTapeout();
  }, []);

  /** Runs the machine on the circuit the learner just published and X Layer verified. */
  function runPublished(): void {
    const current = publish.state;
    if (current.status !== "done") return;
    const { confirmation, quote } = current;
    if (
      confirmation.status !== "PUBLISHED_VERIFIED" ||
      confirmation.network !== "x-layer"
    ) {
      return;
    }
    const ref = { cpu: quote.cpu, id: confirmation.circuitId };
    const label = `your circuit #${confirmation.circuitId} on ${processorNameOf(ref).cpuName ?? `processor ${truncateMiddle(ref.cpu)}`}`;
    enterRun({
      ref,
      source: "CHAIN_USER_PUBLISHED",
      label,
      sentence: label,
      table: previewTable(quote.netlist) ?? [],
      subject: "the circuit you published",
    });
    setWizardOpen(false);
  }

  /** Runs the machine on the prepublished parent once X Layer's copy passed every check. */
  function runSeeded(parent: SeededComposition, verdict: PassedSeed): void {
    const label = `prepublished demo composition #${parent.circuitId} on ${SEED_HOST.name}`;
    enterRun({
      ref: { cpu: parent.cpu, id: BigInt(parent.circuitId) },
      // The parent label promises REFs to other authors' circuits, so it needs them shown.
      source:
        verdict.authors === "other-authors"
          ? "CHAIN_PARENT_REF_VERIFIED"
          : "CHAIN_REFERENCE",
      label,
      sentence: `the ${label}`,
      table: verdict.table,
      subject: "the prepublished parent",
    });
  }

  /** Reads the prepublished parent back from X Layer and runs the machine on it if it passes. */
  function runSeededParent(): void {
    if (seed !== null) seeded.run((verdict) => runSeeded(seed, verdict));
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
      applyBits(indexToBits(index, width));
      if (index + 1 < total) {
        cycleTimer.current = window.setTimeout(() => show(index + 1), stepMs);
      } else {
        setCycling(false);
      }
    };
    show(0);
  }

  /**
   * Brings the machine into view with `focusTarget` under it, and focuses that without scrolling
   * again: the scene and what sits under it together when they fit above the sticky strip, and on
   * a short screen just `fallback`, the part holding the focus.
   */
  function reveal(focusTarget: HTMLElement, fallback: Element): void {
    const machine = machineRef.current;
    // Room above the sticky strip, which html's scroll padding reserves.
    const room =
      window.innerHeight -
      (Number.parseFloat(
        getComputedStyle(document.documentElement).scrollPaddingBottom,
      ) || 0);
    const target =
      machine && machine.getBoundingClientRect().height <= room
        ? machine
        : fallback;
    target.scrollIntoView({
      block: "nearest",
      behavior: reduceMotion ? "auto" : "smooth",
    });
    focusTarget.focus({ preventScroll: true });
  }

  /**
   * The payoff is on the machine, and on a phone the scene sits above the tabs. Its
   * completion notice comes into view under the scene and takes focus, so the next key
   * press starts from what just happened instead of from a button now off screen.
   */
  function showCompletion(title: HTMLElement): void {
    reveal(title, title.closest("[data-tone]") ?? title);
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
    recordAssignedRun(
      mission.id,
      result.passed,
      result.passed ? null : result.firstFailingIndex,
    );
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

  function compareMemory(): void {
    const memory = mission.memory;
    if (memory === null) return;
    const { reference: published } = memory;
    setMemoryComparison({
      key,
      rows: sequentialRows(circuit, MEMORY_LAYOUT, published.nIn),
    });
    steps.request(
      { cpu: published.cpu, id: BigInt(published.circuitId) },
      stepRows(published),
      { nState: published.nState, nOut: published.nOut },
    );
    setTab("xlayer");
  }

  /** One beat: the stored bit becomes what the board says it becomes next, as a LATCH does. */
  function stepBeat(): void {
    const memory = mission.memory;
    if (memory === null) return;
    const stored = ports.inputs.length - memory.stateBits;
    const next = bits.map((bit, index) => {
      if (index < stored) return bit;
      return evaluation.outputs[index - stored] ?? null;
    });
    if (next.some((bit) => bit === null)) return;
    setBeats((count) => count + 1);
    setInputs(next.map((bit): Bit => (bit === 1 ? 1 : 0)));
  }

  function compare(): void {
    if (mission.memory !== null) {
      compareMemory();
      return;
    }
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

  /**
   * What a passing REF mission leads to: publishing the board when GateQuest's processor takes
   * it, or running the prepublished parent. On a phone the X Layer tab comes forward with it.
   */
  const refAction =
    !setup.publishable || runOn !== null
      ? null
      : ENTRY_TARGET?.ok &&
          publishable !== null &&
          publish.state.status === "idle"
        ? (variant: "primary" | "secondary"): ReactElement => (
            <Button
              variant={variant}
              onClick={() => {
                setTab("xlayer");
                startPublish(publishable);
              }}
            >
              Publish this parent circuit
            </Button>
          )
        : seed !== null
          ? (variant: "primary" | "secondary"): ReactElement => (
              <Button
                variant={variant}
                loading={seeded.check.status === "checking"}
                loadingLabel="Reading from X Layer"
                onClick={() => {
                  setTab("xlayer");
                  runSeededParent();
                }}
              >
                Run on X Layer
              </Button>
            )
          : null;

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
          {refAction && next === null ? refAction("primary") : null}
          {next ? (
            <ButtonLink href={`/play/${next.id}`} variant="primary">
              Next mission: {next.title}
            </ButtonLink>
          ) : (
            <>
              <ButtonLink
                href="/modules"
                variant={refAction ? "secondary" : "primary"}
              >
                Browse published modules
              </ButtonLink>
              <ButtonLink href="/import">
                Import a CircuitVerse circuit
              </ButtonLink>
            </>
          )}
          {refAction && next !== null ? refAction("secondary") : null}
          {reference || mission.memory ? (
            <Button
              onClick={() => {
                compare();
                requestAnimationFrame(() =>
                  xlayerRef.current?.scrollIntoView({
                    block: "start",
                    behavior: reduceMotion ? "auto" : "smooth",
                  }),
                );
              }}
            >
              Compare with X Layer reference
            </Button>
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
        <AssignmentBanner />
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
          bay={bay}
          announce={!cycling}
          className={SCENE_CLASS}
        />
        {runOn ? (
          <ChainRunBar run={runOn} onStop={leaveRun} onShow={showRun} />
        ) : null}
        {mission.memory ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-panel border border-rule bg-paper px-4 py-3">
            <Button
              variant="primary"
              onClick={stepBeat}
              disabled={evaluation.outputs.some((bit) => bit === null)}
            >
              Step one beat
            </Button>
            <p className="min-w-0 flex-1 text-meta text-graphite">
              Moves Next beat into Beacon now.{" "}
              {beats > 0
                ? `${beats === 1 ? "1 beat" : `${beats} beats`} so far. `
                : null}
              The stored bit lives in this browser only.
            </p>
          </div>
        ) : null}
        {completion}
      </div>
      <section aria-labelledby="mission-brief" className="max-w-measure">
        <h2 id="mission-brief" className="text-h3">
          Mission brief
        </h2>
        <p className="mt-1 text-graphite">{mission.brief}</p>
      </section>
      <AssignmentPanel missionId={mission.id} />
    </div>
  );

  const credits =
    setup.trayModules.length > 0 ? (
      <div className="space-y-5">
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
              Published on X Layer from the address below. Your board uses a
              copy of its truth table read from X Layer, so the machine runs as
              a local preview.
            </p>
            <ModuleCredit module={module} />
          </section>
        ))}
      </div>
    ) : null;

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

  const xlayerPanel = mission.memory ? (
    <MemoryPanel
      circuit={circuit}
      reference={mission.memory.reference}
      steps={steps.steps}
      compared={memoryComparison === null ? null : memoryComparison.rows}
      outdated={memoryComparison !== null && memoryComparison.key !== key}
      ports={ports.inputs}
      onCompare={compareMemory}
      onCancel={steps.cancel}
    />
  ) : reference ? (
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
    <div className="space-y-4">
      <CompiledPanel
        circuit={circuit}
        noun="composition"
        publishing={
          setup.publishable && ENTRY_TARGET !== null
            ? (compiled) => (
                <PublishEntry
                  // A fresh entry mounts when the wizard closes, so it can take focus back.
                  key={wizardOpen ? "wizard-open" : "wizard-closed"}
                  claimFocus={claimEntryFocus}
                  network={PUBLISH_NETWORK}
                  target={ENTRY_TARGET}
                  processor={ENTRY_PROCESSOR}
                  publish={publish}
                  digest={compiled.digest}
                  onStart={() => startPublish(compiled)}
                  onOpen={() => setWizardOpen(true)}
                  onRun={runPublished}
                  running={runOn?.source === "CHAIN_USER_PUBLISHED"}
                />
              )
            : undefined
        }
        unavailable={
          setup.publishable && ENTRY_TARGET === null
            ? `Publishing opens once this build names a processor to publish to. Until then this ${mission.machine === "half-adder-board" ? "adder" : "composition"} runs in your browser.`
            : undefined
        }
      >
        {seed === null && ENTRY_TARGET !== null ? (
          <p className="text-meta text-graphite">
            GateQuest has not published a parent circuit for this mission on X
            Layer yet, so this machine has no X Layer parent to compare with.
          </p>
        ) : null}
      </CompiledPanel>
      {seed ? (
        <SeededRunPanel
          seed={seed}
          check={seeded.check}
          runningAs={
            runOn !== null &&
            sameRef(runOn.ref, {
              cpu: seed.cpu,
              id: BigInt(seed.circuitId),
            })
              ? runOn.source
              : null
          }
          onRun={runSeededParent}
        />
      ) : null}
    </div>
  );
  const xlayer = <div ref={xlayerRef}>{xlayerPanel}</div>;

  return (
    <>
      <WorkshopLayout
        header={header}
        scene={scene}
        board={board}
        test={test}
        xlayer={xlayer}
        xlayerUnderBoard={setup.publishable}
        credits={credits}
        strip={<CauseEffectStrip state={state} />}
        tab={tab}
        onTabChange={setTab}
      />
      {wizardOpen && publish.state.status !== "idle" ? (
        <PublishWizard
          publish={publish}
          network={PUBLISH_NETWORK}
          processorName={
            PUBLISHING.ok ? (PUBLISHING.value.target?.name ?? null) : null
          }
          onClose={closeWizard}
          onRun={runPublished}
        />
      ) : null}
    </>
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
