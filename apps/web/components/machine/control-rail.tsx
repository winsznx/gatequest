import type { ReactElement, ReactNode } from "react";
import { cx } from "@/components/ui/class-names";
import { sceneX } from "./scene-canvas";
import {
  type ActuatorView,
  type ActuatorWords,
  actuatorNote,
  actuatorTitle,
} from "./use-actuator";

/** The plinth under a scene. Each item sits at the scene x of the part it belongs to. */
export function ControlRail({
  children,
}: {
  children: ReactNode;
}): ReactElement {
  return (
    <div className="relative h-16 border-t border-rule bg-tray">{children}</div>
  );
}

export function RailSlot({
  x,
  children,
}: {
  x: number;
  children: ReactNode;
}): ReactElement {
  return (
    <div
      className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2"
      style={{ left: sceneX(x) }}
    >
      {children}
    </div>
  );
}

interface SensorSwitchProps {
  label: string;
  on: boolean;
  onToggle: () => void;
}

/**
 * The machine toggle under a sensor. It stacks its label over "1 / ON" so it fits under
 * posts that sit about 85px apart on a 375px screen, where the inline ui/Switch would not.
 */
export function SensorSwitch({
  label,
  on,
  onToggle,
}: SensorSwitchProps): ReactElement {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      data-state={on ? "on" : "off"}
      onClick={onToggle}
      className={cx(
        "flex h-12 min-w-[72px] cursor-pointer flex-col items-center justify-center gap-0.5 rounded-control border px-2",
        "transition-colors duration-100 active:translate-y-px",
        on
          ? "border-signal-hi-ink bg-signal-hi-ink text-on-signal hover:bg-signal-hi-ink-strong"
          : "border-rule bg-paper text-ink hover:border-graphite",
      )}
    >
      <span
        className={cx(
          "whitespace-nowrap text-meta-sm",
          on ? "text-on-signal" : "text-graphite",
        )}
      >
        {label}
      </span>
      <span className="whitespace-nowrap font-mono text-meta font-semibold">
        {on ? "1 / ON" : "0 / OFF"}
      </span>
    </button>
  );
}

interface ActuatorTagProps {
  view: ActuatorView;
  words: ActuatorWords;
  /** One line only, for a tag printed on the machine itself: the reason follows the title. */
  compact?: boolean;
}

/** The actuator's state in words, so it never depends on reading the drawing. */
export function ActuatorTag({
  view,
  words,
  compact = false,
}: ActuatorTagProps): ReactElement {
  const note = actuatorNote(view);
  const preview = view.status === "preview";
  const tone =
    view.status === "mismatch"
      ? "border-fault text-fault-ink"
      : view.frozen
        ? "border-dashed border-graphite text-graphite"
        : preview
          ? "border-dashed border-graphite text-ink"
          : "border-rule text-ink";

  return (
    <div
      className={cx(
        "rounded-chip border bg-paper text-center",
        compact ? "px-1.5 py-0.5" : "px-2 py-1",
        tone,
      )}
    >
      <p className="whitespace-nowrap text-meta-sm font-medium">
        {actuatorTitle(view, words)}
        {note && compact ? (
          <span className={cx("font-normal", preview && "text-graphite")}>
            , {note}
          </span>
        ) : null}
      </p>
      {note && !compact ? (
        <p
          className={cx(
            "whitespace-nowrap text-meta-sm",
            preview && "text-graphite",
          )}
        >
          {note}
        </p>
      ) : null}
    </div>
  );
}
