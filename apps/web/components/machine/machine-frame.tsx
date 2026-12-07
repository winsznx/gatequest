"use client";

import type { ReactElement, ReactNode } from "react";
import { cx } from "@/components/ui/class-names";
import {
  currentChainRead,
  liveNarration,
  type MachineState,
} from "@/lib/machine-state";
import { CompactReadout, SceneReadouts } from "./scene-readouts";
import type { BayContents, ReadoutsVariant } from "./types";
import { elapsedSince, useClock } from "./use-clock";

interface MachineFrameProps {
  /** The machine's name, used as the section's accessible name. */
  name: string;
  state: MachineState;
  bay: BayContents;
  /** See MachineSceneProps.announce. */
  announce?: boolean;
  readouts?: ReadoutsVariant;
  children: ReactNode;
  className?: string;
}

/**
 * The scene's text equivalent for screen readers, from the same state that moves the
 * actuators. It speaks once per settled result: a quick X Layer read is announced when it
 * answers, and only a slow one says it is waiting.
 */
function LiveNarration({
  state,
  announce,
}: {
  state: MachineState;
  announce: boolean;
}): ReactElement {
  const read = currentChainRead(state);
  const clock = useClock(read.status === "pending");
  const pendingMs =
    read.status === "pending" && clock
      ? elapsedSince(read.startedAt, clock)
      : null;
  return (
    <p className="sr-only" aria-live="polite" aria-atomic="true">
      {liveNarration(state, { pendingMs, quiet: !announce })}
    </p>
  );
}

/** The panel around a scene: the drawing and its controls, the readouts, and the text equivalent. */
export function MachineFrame({
  name,
  state,
  bay,
  announce = true,
  readouts = "full",
  children,
  className,
}: MachineFrameProps): ReactElement {
  return (
    <section
      aria-label={name}
      className={cx(
        "@container overflow-hidden rounded-panel border border-rule bg-paper",
        className,
      )}
    >
      {children}
      {readouts === "compact" ? (
        <CompactReadout state={state} />
      ) : (
        <SceneReadouts state={state} bay={bay} />
      )}
      <LiveNarration state={state} announce={announce} />
    </section>
  );
}
