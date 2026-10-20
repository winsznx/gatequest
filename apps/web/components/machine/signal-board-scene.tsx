"use client";

import type { Signal } from "@gatequest/logic";
import { type Bit, packBits } from "@gatequest/tapeout";
import type { ReactElement } from "react";
import { cx } from "@/components/ui/class-names";
import { truncateMiddle } from "@/components/ui/format-hex";
import { type Actuation, actuation, packedInputs } from "@/lib/machine-state";
import { RailSlot } from "./control-rail";
import { OUTPUT_CABLE_DELAY_MS } from "./conveyor";
import { LogicBay } from "./logic-bay";
import { MachineFrame } from "./machine-frame";
import { Placed, SCENE_WIDTH, SceneCanvas } from "./scene-canvas";
import { styles } from "./scene-styles";
import { SignalCable } from "./signal-cable";
import type { MachineSceneProps } from "./types";

/**
 * A bench logic trainer: switches along the front edge feed the logic bay from below and
 * lamps along the top are fed from above, the same way a module chip has its inputs on the
 * bottom legs and its outputs on the top ones.
 */
const CENTER_X = 320;
const BAY = { x: CENTER_X, y: 150 };
const LAMP_Y = 50;
const SWITCH_LAMP_Y = 236;
const PLATE = { top: 256, width: 34, height: 48 };
const PIVOT_Y = 280;
const LEVER = 18;
const DISPLAYS = { input: 110, output: 530, y: 150 } as const;

/**
 * Rows spread over x 80..560 at most, so the ends stay clear of the case. Short rows spread
 * wide too: on a phone the bay covers the middle of the board, and switches and lamps out
 * at the sides keep their cables in view.
 */
const ROW_SPAN = 480;
const MAX_ROW_PITCH = 320;
/**
 * Cables meet the bay within 48 units of its centre. The bay is at least 128 units wide
 * at any scene size, so every cable end is hidden under it.
 */
const ENTRY_SPAN = 96;
const MAX_ENTRY_PITCH = 16;
/** Longer rows draw their first parts and a plate for the rest; the strip lists every port. */
const MAX_DRAWN = 8;
/**
 * Up to this many switches and lamps, each control sits right under (or over) the part it
 * belongs to, as on the other machines. The CircuitVerse importer, the only source of
 * signal-board circuits, takes at most 4 inputs and 2 outputs; at 375px four switches
 * still get about 80px each. Bigger boards fall back to one wrapping strip.
 */
const RAIL_INPUTS = 4;
const RAIL_OUTPUTS = 2;
const CORNER = 8;

interface Levels {
  /** Where the outermost cable runs across. */
  first: number;
  /** Offset for each cable further in. */
  step: number;
}

/**
 * Outer cables cross nearest the bay, so a cable never runs over another one's riser:
 * below the bay that means higher up, above it lower down.
 */
const INPUT_LEVELS: Levels = { first: 206, step: 6 };
const OUTPUT_LEVELS: Levels = { first: 96, step: -6 };

interface Slot {
  index: number;
  x: number;
}

interface Row {
  slots: Slot[];
  overflow: { x: number; count: number } | null;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function spread(count: number, span: number, maxPitch: number): number[] {
  if (count <= 0) return [];
  if (count === 1) return [CENTER_X];
  const pitch = Math.min(maxPitch, span / (count - 1));
  const start = CENTER_X - (pitch * (count - 1)) / 2;
  return Array.from({ length: count }, (_, i) => round(start + pitch * i));
}

function rowOf(count: number): Row {
  const crowded = count > MAX_DRAWN;
  const positions = spread(Math.min(count, MAX_DRAWN), ROW_SPAN, MAX_ROW_PITCH);
  const drawn = crowded ? MAX_DRAWN - 1 : count;
  return {
    slots: positions.slice(0, drawn).map((x, index): Slot => ({ index, x })),
    overflow: crowded
      ? { x: positions[MAX_DRAWN - 1] ?? CENTER_X, count: count - drawn }
      : null,
  };
}

/** Vertical to `level`, across to x2, vertical to y2, with rounded corners. */
function elbow(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  level: number,
): string {
  if (Math.abs(x2 - x1) < 0.5) return `M${x1} ${y1} V${y2}`;
  const across = Math.sign(x2 - x1);
  const rise = Math.sign(level - y1);
  const climb = Math.sign(y2 - level);
  const r = Math.min(
    CORNER,
    Math.abs(x2 - x1) / 2,
    Math.abs(level - y1),
    Math.abs(y2 - level),
  );
  return [
    `M${x1} ${y1}`,
    `V${round(level - rise * r)}`,
    `Q${x1} ${level} ${round(x1 + across * r)} ${level}`,
    `H${round(x2 - across * r)}`,
    `Q${x2} ${level} ${x2} ${round(level + climb * r)}`,
    `V${y2}`,
  ].join(" ");
}

/** Each cable's rank from the nearer end of its row: 0 for the outermost cable on either side. */
function crossingRanks(
  xs: readonly number[],
  entries: readonly number[],
): number[] {
  const left = xs.filter((x, i) => x < (entries[i] ?? CENTER_X) - 0.5).length;
  return xs.map((_, i) => (i < left ? i : xs.length - 1 - i));
}

/** Input cables run from each switch up into the bay. */
function inputCables(slots: readonly Slot[]): string[] {
  const xs = slots.map((slot) => slot.x);
  const entries = spread(xs.length, ENTRY_SPAN, MAX_ENTRY_PITCH);
  const ranks = crossingRanks(xs, entries);
  return xs.map((x, i) =>
    elbow(
      x,
      SWITCH_LAMP_Y,
      entries[i] ?? CENTER_X,
      BAY.y,
      INPUT_LEVELS.first + (ranks[i] ?? 0) * INPUT_LEVELS.step,
    ),
  );
}

/** Output cables run from the bay up to each lamp, so a new value travels that way. */
function outputCables(slots: readonly Slot[]): string[] {
  const xs = slots.map((slot) => slot.x);
  const entries = spread(xs.length, ENTRY_SPAN, MAX_ENTRY_PITCH);
  const ranks = crossingRanks(xs, entries);
  return xs.map((x, i) =>
    elbow(
      entries[i] ?? CENTER_X,
      BAY.y,
      x,
      LAMP_Y,
      OUTPUT_LEVELS.first + (ranks[i] ?? 0) * OUTPUT_LEVELS.step,
    ),
  );
}

function sceneLabel(inputs: number, outputs: number): string {
  const lamps = `${outputs} ${outputs === 1 ? "lamp" : "lamps"}`;
  if (inputs === 0) {
    return `Signal board: a logic bay with no inputs that drives ${lamps}`;
  }
  const switches = `${inputs} ${inputs === 1 ? "switch feeds" : "switches feed"}`;
  return `Signal board: ${switches} a logic bay that drives ${lamps}`;
}

function lampClass(act: Actuation, signal: Signal): string | undefined {
  if (act.status === "mismatch") return styles.lampFault;
  if (signal === null) return styles.lampCaution;
  return signal === 1 ? styles.lampHi : undefined;
}

/** The packed byte string shown on a display, cut in the middle when it is long. */
function displayHex(hex: string): string {
  return hex.length > 10 ? truncateMiddle(hex, 2, 2) : hex;
}

function outputByte(outputs: readonly Signal[]): string {
  if (outputs.length === 0 || outputs.some((value) => value === null)) {
    return "?";
  }
  return displayHex(packBits(outputs.filter((value) => value !== null)));
}

/**
 * The sum in decimal on a machine that adds its inputs, "1 + 1 = 2", from each output's place
 * value; null on any other machine. A floating output leaves the total unknown.
 */
function sumWords(
  inputs: readonly Bit[],
  outputs: readonly Signal[],
  places: readonly (number | undefined)[],
): string | null {
  if (places.length === 0 || places.some((place) => place === undefined)) {
    return null;
  }
  const total = outputs.some((value) => value === null)
    ? "?"
    : String(
        outputs.reduce<number>(
          (sum, value, i) => sum + (value ?? 0) * (places[i] ?? 0),
          0,
        ),
      );
  return `${inputs.join(" + ")} = ${total}`;
}

/** A lamp's name with its place value, "Sum, 1s", where the machine adds. */
function lampLabel(port: { label: string; place?: number }): string {
  return port.place === undefined
    ? port.label
    : `${port.label}, ${port.place}s`;
}

function ToggleSwitch({ x, on }: { x: number; on: boolean }): ReactElement {
  const leverTop = on ? PIVOT_Y - LEVER : PIVOT_Y;
  const tipY = on ? PIVOT_Y - LEVER : PIVOT_Y + LEVER;
  return (
    <g>
      {on ? (
        <circle cx={x} cy={SWITCH_LAMP_Y} r={11} className={styles.glow} />
      ) : null}
      <circle
        cx={x}
        cy={SWITCH_LAMP_Y}
        r={5}
        className={cx(styles.lamp, on && styles.lampHi)}
      />
      <rect
        x={x - PLATE.width / 2}
        y={PLATE.top}
        width={PLATE.width}
        height={PLATE.height}
        rx={5}
        className={styles.steelDeep}
      />
      <rect
        x={x - 3.5}
        y={leverTop}
        width={7}
        height={LEVER}
        rx={3.5}
        className={styles.steel}
      />
      <circle cx={x} cy={PIVOT_Y} r={7} className={styles.steel} />
      <circle cx={x} cy={tipY} r={5} className={styles.paper} />
    </g>
  );
}

function OutputLamp({
  x,
  signal,
  act,
}: {
  x: number;
  signal: Signal;
  act: Actuation;
}): ReactElement {
  const lit = signal === 1 && act.status !== "mismatch";
  return (
    <g>
      {lit ? (
        <circle cx={x} cy={LAMP_Y} r={26} className={styles.glow} />
      ) : null}
      <circle cx={x} cy={LAMP_Y} r={17} className={styles.steelDeep} />
      <circle
        cx={x}
        cy={LAMP_Y}
        r={11}
        className={cx(styles.lamp, lampClass(act, signal))}
      />
    </g>
  );
}

function Display({ x }: { x: number }): ReactElement {
  return (
    <g>
      <rect
        x={x - 60}
        y={DISPLAYS.y - 26}
        width={120}
        height={52}
        rx={6}
        className={styles.steelDeep}
      />
      <rect
        x={x - 52}
        y={DISPLAYS.y - 18}
        width={104}
        height={36}
        rx={3}
        className={styles.paper}
      />
      <rect
        x={x - 52}
        y={DISPLAYS.y - 18}
        width={104}
        height={36}
        rx={3}
        className={styles.glass}
      />
    </g>
  );
}

/*
 * Overlay text on the drawing is aria-hidden: the switch strip and the narration below
 * carry the same values in words.
 */

function Silkscreen({
  x,
  children,
}: {
  x: number;
  children: string;
}): ReactElement {
  return (
    <Placed x={x} y={DISPLAYS.y - 30} anchor="above">
      <span
        aria-hidden="true"
        className="block whitespace-nowrap pb-[0.2em] text-[clamp(9px,1.5cqw,12px)] leading-none text-graphite"
      >
        {children}
      </span>
    </Placed>
  );
}

function DisplayValue({
  x,
  value,
}: {
  x: number;
  value: string;
}): ReactElement {
  return (
    <Placed x={x} y={DISPLAYS.y}>
      <span
        aria-hidden="true"
        className="block whitespace-nowrap font-mono text-[clamp(10px,1.9cqw,16px)] leading-none text-ink"
      >
        {value}
      </span>
    </Placed>
  );
}

function OverflowPlate({
  x,
  y,
  count,
}: {
  x: number;
  y: number;
  count: number;
}): ReactElement {
  return (
    <Placed x={x} y={y}>
      <span
        aria-hidden="true"
        className="block whitespace-nowrap rounded-chip border border-ink bg-paper px-[0.4em] py-[0.15em] text-[clamp(9px,1.5cqw,12px)] font-medium text-ink"
      >
        +{count}
      </span>
    </Placed>
  );
}

interface BoardSwitchProps {
  label: string;
  on: boolean;
  onToggle: () => void;
  /** A CSS width the switch must not exceed, so neighbours on the rail never overlap. */
  maxWidth?: string;
}

/**
 * The control-rail toggle with a width cap: port labels can come from imported files and
 * run long, so the label truncates and the full text stays in the accessible name.
 */
function BoardSwitch({
  label,
  on,
  onToggle,
  maxWidth,
}: BoardSwitchProps): ReactElement {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      title={label}
      data-state={on ? "on" : "off"}
      onClick={onToggle}
      style={maxWidth ? { maxWidth } : undefined}
      className={cx(
        "flex h-12 min-w-18 max-w-40 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-control border px-2",
        "transition-colors duration-100 active:translate-y-px",
        on
          ? "border-signal-hi-ink bg-signal-hi-ink text-on-signal hover:bg-signal-hi-ink-strong"
          : "border-rule bg-paper text-ink hover:border-graphite",
      )}
    >
      <span
        className={cx(
          "max-w-full truncate text-meta-sm",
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

type LampTone = "plain" | "preview" | "caution" | "fault";

const LAMP_TAG_TONE: Record<LampTone, string> = {
  plain: "border-rule text-ink",
  preview: "border-dashed border-graphite text-ink",
  caution: "border-caution text-caution-ink",
  fault: "border-fault text-fault-ink",
};

function lampWords(
  signal: Signal,
  act: Actuation,
): { word: string; tone: LampTone } {
  if (act.status === "mismatch")
    return { word: "Results differ", tone: "fault" };
  if (signal === null) return { word: "No signal", tone: "caution" };
  const word = signal === 1 ? "On" : "Off";
  return { word, tone: act.status === "preview" ? "preview" : "plain" };
}

function LampTag({
  label,
  signal,
  act,
  maxWidth,
}: {
  label: string;
  signal: Signal;
  act: Actuation;
  maxWidth?: string;
}): ReactElement {
  const { word, tone } = lampWords(signal, act);
  const lit = signal === 1 && act.status !== "mismatch";
  return (
    <div
      style={maxWidth ? { maxWidth } : undefined}
      className={cx(
        "flex h-12 min-w-18 max-w-44 items-center gap-2 rounded-control border bg-paper px-2.5",
        LAMP_TAG_TONE[tone],
      )}
    >
      <span
        aria-hidden="true"
        className={cx(
          "size-3.5 shrink-0 rounded-full border-[1.5px] border-ink",
          tone === "fault"
            ? "bg-fault"
            : tone === "caution"
              ? "bg-caution"
              : lit
                ? "bg-signal-hi"
                : "bg-paper",
        )}
      />
      <span className="min-w-0">
        <span
          title={label}
          className="block truncate text-meta-sm text-graphite"
        >
          {label}
        </span>
        <span className="block whitespace-nowrap text-meta font-medium">
          {word}
          {tone === "preview" ? (
            <span className="font-normal text-graphite"> (preview)</span>
          ) : null}
        </span>
      </span>
    </div>
  );
}

/** How wide a control under one of `count` evenly spread parts may be, as a share of the scene. */
function slotWidth(xs: readonly number[]): string | undefined {
  if (xs.length < 2) return undefined;
  const pitch = Math.min(...xs.slice(1).map((x, i) => x - (xs[i] ?? 0)));
  return `calc(${round((pitch / SCENE_WIDTH) * 100)}cqw - 0.5rem)`;
}

/**
 * The generic machine for any circuit: one switch per input, one lamp per output, and two
 * displays with the packed input and output bytes. Every lamp, cable and word comes from
 * actuation(state), the same object the narration reads.
 */
export function SignalBoardScene({
  state,
  onToggleInput,
  bay,
  onBayActivate,
  bayActionLabel,
  announce,
  className,
}: MachineSceneProps): ReactElement {
  const act = actuation(state);
  const inputRow = rowOf(state.inputs.length);
  const outputRow = rowOf(state.outputs.length);
  const inCables = inputCables(inputRow.slots);
  const outCables = outputCables(outputRow.slots);
  const bits: Bit[] = state.inputs.map((input) => input.bit);
  const inputByte =
    state.inputs.length === 0 ? "none" : displayHex(packedInputs(state));
  const outByte = outputByte(act.outputs);
  const sum = sumWords(
    bits,
    act.outputs,
    state.outputs.map((port) => port.place),
  );
  const lampXs = [
    ...outputRow.slots.map((slot) => slot.x),
    ...(outputRow.overflow ? [outputRow.overflow.x] : []),
  ];
  const previewLeft = lampXs.length > 0 ? Math.min(...lampXs) : CENTER_X;
  const previewRight = lampXs.length > 0 ? Math.max(...lampXs) : CENTER_X;
  const railed =
    state.inputs.length > 0 &&
    state.inputs.length <= RAIL_INPUTS &&
    state.outputs.length <= RAIL_OUTPUTS;
  const switchWidth = slotWidth(inputRow.slots.map((slot) => slot.x));
  const lampWidth = slotWidth(outputRow.slots.map((slot) => slot.x));

  return (
    <MachineFrame
      name="Signal board"
      state={state}
      bay={bay}
      announce={announce}
      className={className}
    >
      {railed ? (
        <ul
          aria-label="Output lamps"
          className="relative h-16 border-b border-rule bg-tray"
        >
          {outputRow.slots.map((slot) => {
            const port = state.outputs[slot.index];
            if (!port) return null;
            return (
              <li key={`${slot.index}:${port.name}`}>
                <RailSlot x={slot.x}>
                  <LampTag
                    label={lampLabel(port)}
                    signal={act.outputs[slot.index] ?? null}
                    act={act}
                    maxWidth={lampWidth}
                  />
                </RailSlot>
              </li>
            );
          })}
        </ul>
      ) : null}
      <SceneCanvas
        label={sceneLabel(state.inputs.length, state.outputs.length)}
        overlay={
          <>
            <Silkscreen x={DISPLAYS.input}>Input byte</Silkscreen>
            <DisplayValue x={DISPLAYS.input} value={inputByte} />
            <Silkscreen x={DISPLAYS.output}>Output byte</Silkscreen>
            <DisplayValue x={DISPLAYS.output} value={outByte} />
            {sum === null ? null : (
              <Placed x={DISPLAYS.output} y={DISPLAYS.y + 44}>
                <span
                  aria-hidden="true"
                  className="block whitespace-nowrap text-[clamp(10px,1.9cqw,16px)] leading-none font-medium text-ink tabular-nums"
                >
                  {sum}
                </span>
              </Placed>
            )}
            {inputRow.overflow ? (
              <OverflowPlate
                x={inputRow.overflow.x}
                y={PIVOT_Y}
                count={inputRow.overflow.count}
              />
            ) : null}
            {outputRow.overflow ? (
              <OverflowPlate
                x={outputRow.overflow.x}
                y={LAMP_Y}
                count={outputRow.overflow.count}
              />
            ) : null}
            <Placed
              x={BAY.x}
              y={BAY.y}
              interactive={onBayActivate !== undefined}
            >
              <LogicBay
                contents={bay}
                noSignal={act.status === "no-signal"}
                onActivate={onBayActivate}
                actionLabel={bayActionLabel}
              />
            </Placed>
          </>
        }
      >
        <rect
          x={0}
          y={332}
          width={640}
          height={28}
          className={styles.floorBand}
        />
        <line x1={0} x2={640} y1={332} y2={332} className={styles.line} />

        {[56, 544].map((x) => (
          <rect
            key={x}
            x={x}
            y={318}
            width={40}
            height={14}
            rx={2}
            className={styles.steelDeep}
          />
        ))}
        <rect
          x={24}
          y={10}
          width={592}
          height={314}
          rx={14}
          className={styles.steel}
        />
        <rect
          x={36}
          y={22}
          width={568}
          height={290}
          rx={8}
          className={styles.paper}
        />
        {[
          [30, 16],
          [610, 16],
          [30, 318],
          [610, 318],
        ].map(([x, y]) => (
          <circle
            key={`${x}-${y}`}
            cx={x}
            cy={y}
            r={2.5}
            className={styles.steelDeep}
          />
        ))}

        <Display x={DISPLAYS.input} />
        <Display x={DISPLAYS.output} />

        {inputRow.slots.map((slot) => (
          <SignalCable
            key={slot.index}
            d={inCables[slot.index] ?? ""}
            value={bits[slot.index] ?? 0}
          />
        ))}
        {outputRow.slots.map((slot) => (
          <SignalCable
            key={slot.index}
            d={outCables[slot.index] ?? ""}
            value={act.outputs[slot.index] ?? null}
            fault={act.status === "mismatch"}
            delayMs={OUTPUT_CABLE_DELAY_MS}
          />
        ))}

        {inputRow.slots.map((slot) => (
          <ToggleSwitch
            key={slot.index}
            x={slot.x}
            on={bits[slot.index] === 1}
          />
        ))}
        {outputRow.slots.map((slot) => (
          <OutputLamp
            key={slot.index}
            x={slot.x}
            signal={act.outputs[slot.index] ?? null}
            act={act}
          />
        ))}

        {act.status === "preview" ? (
          <rect
            x={previewLeft - 30}
            y={LAMP_Y - 26}
            width={previewRight - previewLeft + 60}
            height={52}
            rx={8}
            className={styles.previewOutline}
          />
        ) : null}
      </SceneCanvas>

      {railed ? (
        <fieldset className="relative h-16 min-w-0 border-t border-rule bg-tray">
          <legend className="sr-only">Input switches</legend>
          {inputRow.slots.map((slot) => {
            const input = state.inputs[slot.index];
            if (!input) return null;
            return (
              <RailSlot key={`${slot.index}:${input.name}`} x={slot.x}>
                <BoardSwitch
                  label={input.label}
                  on={input.bit === 1}
                  onToggle={() => onToggleInput(slot.index)}
                  maxWidth={switchWidth}
                />
              </RailSlot>
            );
          })}
        </fieldset>
      ) : (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3 border-t border-rule bg-tray px-3 py-3">
          {state.inputs.length > 0 ? (
            <fieldset className="min-w-0">
              <legend className="sr-only">Input switches</legend>
              <div className="-m-1 flex max-h-68 flex-wrap gap-2 overflow-y-auto p-1">
                {state.inputs.map((input, index) => (
                  <BoardSwitch
                    // Port names come from user files and need not be unique; position is identity.
                    key={`${index}:${input.name}`}
                    label={input.label}
                    on={input.bit === 1}
                    onToggle={() => onToggleInput(index)}
                  />
                ))}
              </div>
            </fieldset>
          ) : (
            <p className="text-meta text-graphite">
              This circuit has no inputs.
            </p>
          )}
          <ul
            aria-label="Output lamps"
            className="-m-1 flex max-h-68 flex-wrap gap-2 overflow-y-auto p-1 @min-[34rem]:ml-auto"
          >
            {state.outputs.map((port, index) => (
              <li key={`${index}:${port.name}`}>
                <LampTag
                  label={lampLabel(port)}
                  signal={act.outputs[index] ?? null}
                  act={act}
                />
              </li>
            ))}
          </ul>
        </div>
      )}
    </MachineFrame>
  );
}
