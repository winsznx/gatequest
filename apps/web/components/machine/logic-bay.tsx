import type { ReactElement } from "react";
import { cx } from "@/components/ui/class-names";
import { sentenceCase } from "./format";
import { ModuleChip } from "./module-chip";
import { styles } from "./scene-styles";
import type { BayContents } from "./types";

interface LogicBayProps {
  contents: BayContents;
  /** actuation() reported no signal: the bay lights its amber lamp. */
  noSignal: boolean;
  onActivate?: () => void;
  /** What pressing the bay does, said after what it holds. */
  actionLabel?: string;
}

function gateWords(count: number): string {
  if (count === 0) return "no gates";
  return count === 1 ? "1 gate" : `${count} gates`;
}

function moduleWords(count: number): string {
  return count === 1 ? "1 module" : `${count} modules`;
}

/** What a draft holds: "2 gates", "2 modules", "1 gate and 2 modules", "no gates". */
function draftPartsWords(nandCount: number, moduleCount: number): string {
  if (moduleCount === 0) return gateWords(nandCount);
  if (nandCount === 0) return moduleWords(moduleCount);
  return `${gateWords(nandCount)} and ${moduleWords(moduleCount)}`;
}

/** "your draft, 2 modules" or "imported circuit, 5 gates", lower case to sit in a sentence. */
function loosePartsWords(
  contents: Extract<BayContents, { kind: "draft" | "imported" }>,
): string {
  return contents.kind === "draft"
    ? `your draft, ${draftPartsWords(contents.nandCount, contents.moduleCount)}`
    : `imported circuit, ${gateWords(contents.gateCount)}`;
}

export function bayDescription(
  contents: BayContents,
  noSignal: boolean,
): string {
  const inside =
    contents.kind === "empty"
      ? "no logic installed"
      : contents.kind === "module"
        ? `${contents.chip.label} module #${contents.chip.circuitId} installed`
        : loosePartsWords(contents);
  return `Logic bay: ${inside}${noSignal ? ", no signal" : ""}`;
}

const SOCKET_SLOTS = [8, 17, 26, 35, 44, 53, 62, 71];
const HOLE_ROWS = [6, 12, 18];
const MAX_GLYPHS = 4;

function EmptySocket(): ReactElement {
  return (
    <svg viewBox="0 0 84 24" className="h-[2.4em] w-[8.4em]" aria-hidden="true">
      <rect
        x="0.75"
        y="0.75"
        width="82.5"
        height="22.5"
        rx="3"
        className={styles.steelDeep}
      />
      <rect
        x="5"
        y="3"
        width="74"
        height="4"
        rx="1"
        className={styles.fillSteel}
      />
      <rect
        x="5"
        y="17"
        width="74"
        height="4"
        rx="1"
        className={styles.fillSteel}
      />
      {SOCKET_SLOTS.map((x) => (
        <g key={x} className={styles.fillInk}>
          <rect x={x} y="4" width="5" height="2" />
          <rect x={x} y="18" width="5" height="2" />
        </g>
      ))}
    </svg>
  );
}

type Glyph = "nand" | "module";

/**
 * Hand-wired logic on a perfboard: a NAND symbol for each loose gate and a small DIP chip for each
 * published module, like the chip the bay shows for an installed module, up to four in all.
 */
function DraftBoard({
  nandCount,
  moduleCount,
}: {
  nandCount: number;
  moduleCount: number;
}): ReactElement {
  const glyphs: Glyph[] = [
    ...Array.from({ length: moduleCount }, (): Glyph => "module"),
    ...Array.from({ length: nandCount }, (): Glyph => "nand"),
  ].slice(0, MAX_GLYPHS);
  const centers = glyphs.map((glyph, i) => ({
    glyph,
    center: 42 - (glyphs.length - 1) * 9 + i * 18,
  }));
  return (
    <svg viewBox="0 0 84 24" className="h-[2.4em] w-[8.4em]" aria-hidden="true">
      <rect
        x="0.75"
        y="0.75"
        width="82.5"
        height="22.5"
        rx="3"
        className={styles.tray}
      />
      {HOLE_ROWS.map((y) => (
        <line
          key={y}
          x1="5"
          x2="80"
          y1={y}
          y2={y}
          className={styles.perfHoles}
        />
      ))}
      {centers.map(({ glyph, center }) =>
        glyph === "nand" ? (
          <g key={center} transform={`translate(${center - 7} 6)`}>
            <path d="M0 0 H6 A6 6 0 0 1 6 12 H0 Z" className={styles.paper} />
            <circle cx="13.6" cy="6" r="1.6" className={styles.paper} />
          </g>
        ) : (
          <g key={center} transform={`translate(${center - 7} 4)`}>
            {[2.5, 7, 11.5].map((x) => (
              <g key={x} className={styles.fillInk}>
                <rect x={x - 0.75} y="0" width="1.5" height="2.5" />
                <rect x={x - 0.75} y="13.5" width="1.5" height="2.5" />
              </g>
            ))}
            <rect
              x="0"
              y="2"
              width="14"
              height="12"
              rx="1"
              className="fill-chip-body stroke-ink stroke-1"
            />
            <circle cx="3" cy="5" r="1" className="fill-chip-print/60" />
          </g>
        ),
      )}
    </svg>
  );
}

/**
 * The glass logic bay on the machine. It shows what drives the machine (nothing, the
 * learner's draft, or an installed module chip) and lights an amber lamp when there is
 * no signal. Sized in em from the scene width, with a legible floor on small screens.
 */
export function LogicBay({
  contents,
  noSignal,
  onActivate,
  actionLabel,
}: LogicBayProps): ReactElement {
  // The caption is short enough for the bay at 375px; the accessible name says it in full.
  const caption =
    contents.kind === "empty"
      ? "No logic installed"
      : contents.kind === "module"
        ? null
        : contents.kind === "draft"
          ? sentenceCase(loosePartsWords(contents))
          : `Imported, ${gateWords(contents.gateCount)}`;

  const body = (
    <span className="flex h-[6.6em] flex-col items-center gap-[0.3em] rounded-[0.5em] border-[1.5px] border-ink px-[0.5em] pt-[0.45em] pb-[0.5em] [background:linear-gradient(var(--glass),var(--glass)),var(--paper)]">
      <span className="flex w-full items-center gap-[0.4em] text-[0.82em] leading-none">
        <span
          className={cx(
            "size-[0.85em] shrink-0 rounded-full border-[1.5px] border-ink",
            noSignal ? "bg-caution" : "bg-paper",
          )}
        />
        <span
          className={
            noSignal ? "font-semibold text-caution-ink" : "text-graphite"
          }
        >
          {noSignal ? "No signal" : "Logic bay"}
        </span>
      </span>
      <span className="flex w-full flex-1 items-center justify-center">
        {contents.kind === "empty" ? <EmptySocket /> : null}
        {contents.kind === "draft" ? (
          <DraftBoard
            nandCount={contents.nandCount}
            moduleCount={contents.moduleCount}
          />
        ) : null}
        {contents.kind === "imported" ? (
          <DraftBoard nandCount={contents.gateCount} moduleCount={0} />
        ) : null}
        {contents.kind === "module" ? (
          <span className="[--chip-scale:0.9em]">
            <ModuleChip chip={contents.chip} size="sm" />
          </span>
        ) : null}
      </span>
      {caption ? (
        <span className="max-w-full truncate text-[0.88em] leading-[1.15] text-ink">
          {caption}
        </span>
      ) : null}
    </span>
  );

  const frame =
    "block w-[11.4em] rounded-[0.8em] border-[1.5px] border-ink bg-steel p-[0.4em] text-left text-[clamp(11px,1.75cqw,16px)]";

  if (onActivate) {
    return (
      <button
        type="button"
        onClick={onActivate}
        aria-label={
          actionLabel
            ? `${bayDescription(contents, noSignal)}. ${actionLabel}`
            : bayDescription(contents, noSignal)
        }
        className={cx(
          frame,
          "cursor-pointer transition-[translate] duration-150 hover:-translate-y-px",
        )}
      >
        {body}
      </button>
    );
  }

  return <div className={frame}>{body}</div>;
}
