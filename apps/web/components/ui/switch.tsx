"use client";

import type {
  ComponentPropsWithRef,
  MouseEvent,
  ReactElement,
  ReactNode,
} from "react";
import { cx } from "./class-names";

export type SwitchSize = "md" | "lg";

export interface SwitchProps
  extends Omit<
    ComponentPropsWithRef<"button">,
    "children" | "onChange" | "role" | "type" | "value" | "aria-checked"
  > {
  checked: boolean;
  /** The accessible name, such as "Sensor A". Visible unless hideLabel is set. */
  label: ReactNode;
  onCheckedChange?: (checked: boolean) => void;
  /** Keeps the label for screen readers only, when the scene draws its own. */
  hideLabel?: boolean;
  /** "lg" is the machine toggle on a scene. */
  size?: SwitchSize;
}

const TRACK: Record<SwitchSize, string> = {
  md: "h-7 w-12",
  lg: "h-9 w-16",
};

const THUMB: Record<SwitchSize, string> = {
  md: "size-5",
  lg: "size-7",
};

const THUMB_ON: Record<SwitchSize, string> = {
  md: "translate-x-5",
  lg: "translate-x-7",
};

const TEXT: Record<SwitchSize, string> = {
  md: "text-control",
  lg: "text-body font-medium",
};

/**
 * A slide switch for machine inputs. The state is always written out as
 * "1 / ON" or "0 / OFF", so it never depends on color or thumb position alone.
 */
export function Switch({
  checked,
  label,
  onCheckedChange,
  hideLabel = false,
  size = "md",
  className,
  onClick,
  ...rest
}: SwitchProps): ReactElement {
  function handleClick(event: MouseEvent<HTMLButtonElement>): void {
    onClick?.(event);
    if (!event.defaultPrevented) onCheckedChange?.(!checked);
  }

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      data-state={checked ? "on" : "off"}
      onClick={handleClick}
      className={cx(
        "inline-flex min-h-11 items-center gap-3 rounded-control px-2 text-left transition-colors duration-150 not-disabled:hover:bg-tray disabled:cursor-not-allowed disabled:opacity-55",
        className,
      )}
      {...rest}
    >
      <span className={cx(TEXT[size], "text-ink", hideLabel && "sr-only")}>
        {label}
      </span>
      <span
        aria-hidden="true"
        className={cx(
          "relative inline-flex shrink-0 items-center rounded-control border transition-colors duration-150",
          TRACK[size],
          checked
            ? "border-signal-hi-ink bg-signal-hi"
            : "border-signal-lo bg-tray",
        )}
      >
        <span
          className={cx(
            "absolute left-[3px] flex items-center justify-center rounded-chip border bg-paper transition-transform duration-150 ease-settle",
            THUMB[size],
            checked
              ? cx(THUMB_ON[size], "border-signal-hi-ink")
              : "border-signal-lo",
          )}
        >
          <span className="h-1/2 w-px bg-signal-lo/60" />
        </span>
      </span>
      <span
        aria-hidden="true"
        className={cx(
          "w-[7ch] font-mono",
          TEXT[size],
          checked ? "text-signal-hi-ink" : "text-graphite",
        )}
      >
        {checked ? "1 / ON" : "0 / OFF"}
      </span>
    </button>
  );
}
