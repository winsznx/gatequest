"use client";

import { getModule, MACHINES } from "@gatequest/content";
import type { Bit } from "@gatequest/tapeout";
import {
  type ReactElement,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { curatedBenchModule } from "@/components/home/bench-modules";
import { LoadingGateScene } from "@/components/machine/loading-gate-scene";
import { useReducedMotion } from "@/components/machine/use-reduced-motion";
import { toggleBit } from "@/lib/bits";
import type { ChainRead } from "@/lib/machine-state";
import {
  allInputRows,
  moduleMachineState,
  moduleRef,
  tableRowRead,
} from "@/lib/module-machine";
import { useChainTable } from "@/lib/use-chain-read";

const MACHINE = MACHINES["loading-gate"];
const AND = curatedBenchModule(getModule("and-gatesmith-1"));
const ROWS = allInputRows(MACHINE.inputs.length);

/**
 * Sensor positions the hero steps through, one switch flipping per step. It starts one flip away
 * from 1,1, so the gate opens on the first step and shuts on the second.
 */
const CYCLE: readonly (readonly Bit[])[] = [
  [0, 1],
  [1, 1],
  [1, 0],
  [0, 0],
];
const STEP_MS = 1600;
/** Under reduced motion nothing cycles, and the gate stands open for both sensors on. */
const STILL: readonly Bit[] = [1, 1];

/**
 * The loading gate with GateSmith's published AND in its bay, running on its own until the
 * visitor flips a sensor. Every row is read from X Layer once, at one block, when the hero
 * mounts; until that answer lands the scene says it runs on a local preview, and a row is
 * only shown as X Layer's when that read returned it. Flipping a sensor never sends a read.
 */
export function HeroMachine(): ReactElement {
  const reducedMotion = useReducedMotion();
  const table = useChainTable();
  const frame = useRef<HTMLDivElement>(null);
  const [touched, setTouched] = useState<Bit[] | null>(null);
  const [step, setStep] = useState(0);
  const [onScreen, setOnScreen] = useState(true);

  // Reading on mount is synchronising with X Layer: the hook aborts the read on unmount.
  const readTable = useEffectEvent(() => {
    table.request(moduleRef(AND.module), ROWS, AND.module.nOut);
  });
  useEffect(() => {
    readTable();
  }, []);

  useEffect(() => {
    const node = frame.current;
    if (node === null) return;
    const observer = new IntersectionObserver(([entry]) => {
      setOnScreen(entry?.isIntersecting ?? false);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const cycling = touched === null && !reducedMotion && onScreen;
  useEffect(() => {
    if (!cycling) return;
    const timer = window.setInterval(() => {
      setStep((current) => (current + 1) % CYCLE.length);
    }, STEP_MS);
    return () => window.clearInterval(timer);
  }, [cycling]);

  const inputs: readonly Bit[] =
    touched ?? (reducedMotion ? STILL : (CYCLE[step] ?? STILL));
  const read = readFor(table.table, inputs);
  const state = moduleMachineState({
    machine: MACHINE,
    inputs,
    module: AND.module,
    read,
  });

  function toggleInput(index: number): void {
    setTouched(toggleBit(inputs, index));
  }

  return (
    <div ref={frame} className="hero-machine w-full">
      <LoadingGateScene
        state={state}
        onToggleInput={toggleInput}
        bay={{ kind: "module", chip: AND.chip }}
        announce={touched !== null}
        readouts="compact"
      />
    </div>
  );
}

/** The X Layer answer for these inputs out of the one table read, or why there is none yet. */
function readFor(
  table: ReturnType<typeof useChainTable>["table"],
  inputs: readonly Bit[],
): ChainRead {
  switch (table.status) {
    case "done":
      return tableRowRead(table.rows, inputs, table.elapsedMs);
    case "pending":
      return {
        status: "pending",
        inputs: [...inputs],
        startedAt: table.startedAt,
      };
    case "error":
      return {
        status: "error",
        inputs: [...inputs],
        code: table.code,
        message: table.message,
        retryable: table.retryable,
      };
    default:
      return { status: "idle" };
  }
}
