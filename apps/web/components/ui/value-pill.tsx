import type { Signal } from "@gatequest/logic";
import type { ReactElement } from "react";
import { cx } from "./class-names";

export type ValuePillSize = "sm" | "md";

type Glyph = "1" | "0" | "?";

/** Shape carries the value as well as color: 1 is filled, 0 is outlined, ? is dashed. */
const GLYPH_STYLES: Record<Glyph, string> = {
  "1": "border-signal-hi-ink bg-signal-hi-ink text-on-signal",
  "0": "border-signal-lo bg-transparent text-ink",
  // An opaque tint mixed into paper, so the amber ink keeps its contrast on tray rows too.
  "?": "border-dashed border-caution-ink bg-[color-mix(in_oklab,var(--caution)_12%,var(--paper))] text-caution-ink",
};

const SIZES: Record<ValuePillSize, string> = {
  sm: "h-5 min-w-5 px-1 text-meta-sm",
  md: "h-6 min-w-6 px-1.5 text-meta",
};

export interface ValuePillProps {
  /** A pin or output value. null is floating or unknown and shows as "?". */
  value: Signal;
  /** Read before the value by screen readers, such as "Sensor A". */
  label?: string;
  size?: ValuePillSize;
  className?: string;
}

export function ValuePill({
  value,
  label,
  size = "md",
  className,
}: ValuePillProps): ReactElement {
  const glyph: Glyph = value === null ? "?" : value === 1 ? "1" : "0";
  const spoken = value === null ? "no signal" : glyph;
  return (
    <span
      data-value={glyph}
      className={cx(
        "inline-flex shrink-0 items-center justify-center rounded-chip border font-mono font-medium leading-none",
        SIZES[size],
        GLYPH_STYLES[glyph],
        className,
      )}
    >
      <span aria-hidden="true">{glyph}</span>
      <span className="sr-only">{label ? `${label}: ${spoken}` : spoken}</span>
    </span>
  );
}
