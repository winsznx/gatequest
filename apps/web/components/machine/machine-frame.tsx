import type { ReactElement, ReactNode } from "react";
import { cx } from "@/components/ui/class-names";
import { type MachineState, narrate } from "@/lib/machine-state";
import { SceneReadouts } from "./scene-readouts";

interface MachineFrameProps {
  /** The machine's name, used as the section's accessible name. */
  name: string;
  state: MachineState;
  children: ReactNode;
  className?: string;
}

/**
 * The panel around a scene: the drawing and its controls, the readouts, and the text
 * equivalent. narrate() is generated from the same state that moves the actuators.
 */
export function MachineFrame({
  name,
  state,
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
      <SceneReadouts state={state} />
      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {narrate(state)}
      </p>
    </section>
  );
}
