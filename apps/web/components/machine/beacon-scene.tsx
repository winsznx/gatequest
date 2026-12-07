"use client";

import type { ReactElement } from "react";
import { cx } from "@/components/ui/class-names";
import {
  ActuatorTag,
  ControlRail,
  RailSlot,
  SensorSwitch,
} from "./control-rail";
import { OUTPUT_CABLE_DELAY_MS } from "./conveyor";
import { LogicBay } from "./logic-bay";
import { MachineFrame } from "./machine-frame";
import { Placed, SceneCanvas } from "./scene-canvas";
import { styles } from "./scene-styles";
import { SignalCable } from "./signal-cable";
import type { MachineSceneProps } from "./types";
import { type ActuatorWords, useActuator } from "./use-actuator";

/** Input order follows the board: alarm, keep lit, then the stored bit as it is now. */
const ALARM = 0;
const KEEP = 1;
const STORED = 2;

const RAIL_X = [110, 300, 560];
const BAY = { x: 150, y: 92 };
const TOWER_X = 560;
const CELL = { x: 352, y: 132, w: 124, h: 84 };

const WORDS: ActuatorWords = {
  on: "Lit next beat",
  off: "Dark next beat",
  frozen: "Next beat unknown",
};

const CABLES = [
  {
    index: ALARM,
    d: `M110 214 V112 Q110 100 122 100 H${BAY.x}`,
  },
  {
    index: KEEP,
    d: `M300 300 V250 Q300 238 288 238 H222 Q210 238 210 226 V96 Q210 84 198 84 H${BAY.x}`,
  },
  {
    index: STORED,
    // The stored bit leaves the memory cell and goes back into the bay: the loop a latch closes.
    d: `M${CELL.x} ${CELL.y + 36} H262 Q250 ${CELL.y + 36} 250 ${CELL.y + 24} V52 Q250 40 238 40 H${BAY.x + 12} Q${BAY.x} 40 ${BAY.x} 52 V${BAY.y}`,
  },
];
const CABLE_NEXT = `M${BAY.x + 120} 112 H${CELL.x + CELL.w - 48} Q${CELL.x + CELL.w - 36} 112 ${CELL.x + CELL.w - 36} 124 V${CELL.y}`;
const CABLE_LAMP = `M${CELL.x + CELL.w} ${CELL.y + 36} H${TOWER_X - 8}`;

function AlarmButton({ pressed }: { pressed: boolean }): ReactElement {
  return (
    <g>
      <rect x={104} y={232} width={12} height={100} className={styles.steel} />
      <rect
        x={84}
        y={206}
        width={52}
        height={28}
        rx={4}
        className={styles.steelDeep}
      />
      <path
        d="M92 206 a18 14 0 0 1 36 0 z"
        className={cx(styles.cap, pressed && styles.capPressed)}
      />
    </g>
  );
}

/**
 * Mission 3. A beacon remembers one bit. The board works out what that bit becomes at the next
 * beat from the alarm, Keep lit and the bit as it is now; the memory cell holds the bit, and Step
 * (outside the scene) moves the next value in, the way a TapeOut LATCH does between beats.
 */
export function BeaconScene({
  state,
  onToggleInput,
  bay,
  onBayActivate,
  bayActionLabel,
  announce,
  className,
}: MachineSceneProps): ReactElement {
  const next = useActuator(state);
  const bits = RAIL_X.map((_, index) => state.inputs[index]?.bit ?? 0);
  const lit = bits[STORED] === 1;

  return (
    <MachineFrame
      name="Alarm beacon"
      state={state}
      bay={bay}
      announce={announce}
      className={className}
    >
      <SceneCanvas
        label="Alarm beacon: an alarm button, a Keep lit switch, a logic bay, a one-bit memory cell and the beacon tower"
        overlay={
          <>
            <Placed
              x={BAY.x}
              y={BAY.y}
              interactive={onBayActivate !== undefined}
            >
              <LogicBay
                contents={bay}
                noSignal={next.status === "no-signal"}
                onActivate={onBayActivate}
                actionLabel={bayActionLabel}
              />
            </Placed>
            <Placed x={CELL.x + CELL.w / 2} y={CELL.y + CELL.h + 34}>
              <ActuatorTag view={next} words={WORDS} compact />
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
        {RAIL_X.map((x) => (
          <line
            key={x}
            x1={x}
            x2={x}
            y1={332}
            y2={360}
            className={styles.conduit}
          />
        ))}

        {CABLES.map((cable) => (
          <SignalCable
            key={cable.index}
            d={cable.d}
            value={bits[cable.index] ?? 0}
          />
        ))}
        <SignalCable
          d={CABLE_NEXT}
          value={next.signal}
          fault={next.status === "mismatch"}
          delayMs={OUTPUT_CABLE_DELAY_MS}
        />
        <SignalCable d={CABLE_LAMP} value={bits[STORED] ?? 0} />

        <AlarmButton pressed={bits[ALARM] === 1} />

        {/* Keep lit: a lever box on a post. */}
        <rect x={294} y={300} width={12} height={32} className={styles.steel} />
        <rect
          x={272}
          y={268}
          width={56}
          height={34}
          rx={4}
          className={styles.steelDeep}
        />
        <circle
          cx={300}
          cy={285}
          r={6}
          className={cx(styles.lamp, bits[KEEP] === 1 && styles.lampHi)}
        />

        {/* The memory cell: the one stored bit, now and next. */}
        <rect
          x={CELL.x}
          y={CELL.y}
          width={CELL.w}
          height={CELL.h}
          rx={6}
          className={styles.steelDeep}
        />
        <rect
          x={CELL.x + 8}
          y={CELL.y + 8}
          width={CELL.w - 16}
          height={CELL.h - 16}
          rx={4}
          className={styles.paper}
        />
        <circle
          cx={CELL.x + 36}
          cy={CELL.y + 36}
          r={10}
          className={cx(styles.lamp, lit && styles.lampHi)}
        />
        <circle
          cx={CELL.x + CELL.w - 36}
          cy={CELL.y + 36}
          r={10}
          className={cx(
            styles.lamp,
            next.signal === 1 && styles.lampHi,
            next.signal === null && styles.lampCaution,
          )}
        />
        <text
          x={CELL.x + 36}
          y={CELL.y + 64}
          textAnchor="middle"
          fontSize={10}
          letterSpacing={0.6}
          className={styles.fillInk}
        >
          NOW
        </text>
        <text
          x={CELL.x + CELL.w - 36}
          y={CELL.y + 64}
          textAnchor="middle"
          fontSize={10}
          letterSpacing={0.6}
          className={styles.fillInk}
        >
          NEXT
        </text>

        {/* The beacon tower. Its lamp shows the stored bit, never the next one. */}
        <rect
          x={TOWER_X - 8}
          y={120}
          width={16}
          height={212}
          className={styles.steel}
        />
        <rect
          x={TOWER_X - 36}
          y={312}
          width={72}
          height={20}
          className={styles.steelDeep}
        />
        <rect
          x={TOWER_X - 20}
          y={104}
          width={40}
          height={16}
          className={styles.steelDeep}
        />
        {lit ? (
          <>
            <circle cx={TOWER_X} cy={76} r={52} className={styles.glow} />
            <path
              d={`M${TOWER_X - 40} 76 h-40 M${TOWER_X + 40} 76 h40 M${TOWER_X - 30} 44 l-26 -20 M${TOWER_X + 30} 44 l26 -20`}
              className={styles.beam}
            />
          </>
        ) : null}
        <path
          d={`M${TOWER_X - 22} 104 V72 a22 22 0 0 1 44 0 V104 z`}
          className={cx(styles.glass, styles.lamp, lit && styles.lampHi)}
        />

        {next.status === "preview" ? (
          <rect
            x={CELL.x - 8}
            y={CELL.y - 8}
            width={CELL.w + 16}
            height={CELL.h + 16}
            rx={8}
            className={styles.previewOutline}
          />
        ) : null}
      </SceneCanvas>

      <ControlRail>
        {RAIL_X.map((x, index) => {
          const input = state.inputs[index];
          if (!input) return null;
          return (
            <RailSlot key={input.name} x={x}>
              <SensorSwitch
                label={input.label}
                on={input.bit === 1}
                onToggle={() => onToggleInput(index)}
              />
            </RailSlot>
          );
        })}
      </ControlRail>
    </MachineFrame>
  );
}
