import type { ReactElement } from "react";
import { cx } from "@/components/ui/class-names";
import { shortAddress } from "./format";
import type { ModuleChipData } from "./types";

export type ModuleChipSize = "sm" | "md";

/** Base type size per chip size. Every chip dimension is in em, so it scales as one piece. */
const CHIP_PX: Record<ModuleChipSize, number> = { sm: 10, md: 13 };

const LEG_PITCH_EM = 1.05;
const MIN_BODY_EM = 9;
/** The smallest package drawn is a DIP-8: four legs a side, whatever the pin count. */
const MIN_LEGS_PER_SIDE = 4;

export interface ModuleChipProps {
  chip: ModuleChipData;
  size?: ModuleChipSize;
  /** Makes the chip a button, for trays where picking a chip installs it. */
  onClick?: () => void;
  /**
   * The button's accessible name when it names an action ("Install AND circuit #1 on
   * GateSmith"). The button is then an action, not a toggle, so `selected` is not announced.
   * Without it the name is the chip's credit. Only used with onClick.
   */
  actionLabel?: string;
  /** Marks the chip that is currently installed. Only used with onClick. */
  selected?: boolean;
  className?: string;
}

/** The chip's full credit: the processor it lives on and, when known, its owner address. */
export function moduleChipName(chip: ModuleChipData): string {
  const processor = chip.cpuName
    ? `${chip.cpuName} (${shortAddress(chip.cpu)})`
    : shortAddress(chip.cpu);
  const owner = chip.owner ? `, owned by ${shortAddress(chip.owner)}` : "";
  return `${chip.label} module #${chip.circuitId} on processor ${processor}${owner}`;
}

interface Leg {
  id: string;
  /** A pin of the module. The package's other legs are not connected. */
  wired: boolean;
}

/** One side of the package: the module's pins first, then unconnected legs. */
function legRow(prefix: string, pins: number, legs: number): Leg[] {
  return Array.from({ length: legs }, (_, i) => ({
    id: `${prefix}${i}`,
    wired: i < pins,
  }));
}

function Legs({
  legs,
  side,
}: {
  legs: Leg[];
  side: "top" | "bottom";
}): ReactElement {
  return (
    <span className="flex h-[0.75em] justify-evenly px-[0.9em]">
      {legs.map((leg) => (
        <span
          key={leg.id}
          data-wired={leg.wired}
          className={cx(
            "w-[0.55em] border-[1.5px] border-ink",
            side === "top"
              ? "rounded-t-[0.12em] border-b-0"
              : "rounded-b-[0.12em] border-t-0",
            leg.wired ? "bg-steel" : "bg-steel-deep opacity-50",
          )}
        />
      ))}
    </span>
  );
}

/**
 * The epoxy body keeps one dark color in both themes, like a real chip. Its outline uses
 * --ink, so on a dark bench the body still has a visible edge.
 */
function ChipArt({ chip }: { chip: ModuleChipData }): ReactElement {
  const legsPerSide = Math.max(MIN_LEGS_PER_SIDE, chip.nIn, chip.nOut);
  const bodyEm = Math.max(MIN_BODY_EM, legsPerSide * LEG_PITCH_EM + 1.8);
  return (
    <span className="inline-flex flex-col">
      <Legs legs={legRow("out", chip.nOut, legsPerSide)} side="top" />
      <span
        className="relative flex flex-col justify-center gap-[0.35em] rounded-[0.25em] border-[1.5px] border-ink bg-chip-body py-[0.5em] pr-[0.7em] pl-[1.3em] text-chip-print"
        style={{ minWidth: `${bodyEm}em` }}
      >
        <span className="absolute top-1/2 left-0 h-[1.1em] w-[0.55em] -translate-y-1/2 rounded-r-full border border-l-0 border-chip-print/40 bg-chip-print/15" />
        <span className="absolute bottom-[0.4em] left-[0.45em] size-[0.3em] rounded-full bg-chip-print/50" />
        <span className="flex items-baseline justify-between gap-[0.6em] leading-none">
          <span className="truncate text-[1.25em] font-semibold tracking-[-0.01em]">
            {chip.label}
          </span>
          <span className="font-mono text-[1em] text-chip-print/85">
            #{chip.circuitId}
          </span>
        </span>
        <span className="font-mono text-[0.85em] leading-none text-chip-print/70">
          {shortAddress(chip.cpu)}
        </span>
      </span>
      <Legs legs={legRow("in", chip.nIn, legsPerSide)} side="bottom" />
    </span>
  );
}

/**
 * A published module drawn as a DIP chip: outputs on the top legs, inputs on the bottom
 * legs, the label and circuit id printed on the body, and the processor's short address.
 * Small modules still get a full DIP-8 package; legs beyond the module's pins are drawn
 * dimmed as unconnected. A parent can rescale either size with --chip-scale.
 */
export function ModuleChip({
  chip,
  size = "md",
  onClick,
  actionLabel,
  selected,
  className,
}: ModuleChipProps): ReactElement {
  const name = moduleChipName(chip);
  const style = { fontSize: `var(--chip-scale, ${CHIP_PX[size]}px)` };

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-pressed={actionLabel === undefined ? selected : undefined}
        aria-label={actionLabel ?? name}
        title={name}
        style={style}
        className={cx(
          "inline-flex cursor-pointer rounded-control border p-[0.45em] leading-none",
          "transition-[translate,box-shadow,border-color] duration-150",
          "hover:-translate-y-0.5 hover:shadow-lift",
          selected
            ? "border-signal-hi-ink bg-signal-hi/10"
            : "border-transparent",
          className,
        )}
      >
        <ChipArt chip={chip} />
      </button>
    );
  }

  return (
    <span
      role="img"
      aria-label={name}
      title={name}
      style={style}
      className={cx("inline-flex leading-none", className)}
    >
      <ChipArt chip={chip} />
    </span>
  );
}
