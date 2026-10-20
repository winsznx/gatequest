"use client";

import { type ReactElement, useState } from "react";
import { cx } from "@/components/ui/class-names";
import {
  ActuatorTag,
  ControlRail,
  RailSlot,
  SensorSwitch,
} from "./control-rail";
import { ACTUATOR_DELAY_MS, OUTPUT_CABLE_DELAY_MS } from "./conveyor";
import { LogicBay } from "./logic-bay";
import { MachineFrame } from "./machine-frame";
import { Placed, SceneCanvas } from "./scene-canvas";
import { styles } from "./scene-styles";
import { SignalCable } from "./signal-cable";
import type { MachineSceneProps } from "./types";
import { type ActuatorWords, useActuator } from "./use-actuator";

/** Input order follows the parent circuit: guard closed, left button, right button. */
const GUARD = 0;
const LEFT = 1;
const RIGHT = 2;

const PRESS_X = 380;
const BUTTONS = [
  { index: LEFT, x: 110 },
  { index: RIGHT, x: 548 },
] as const;
/** The guard switch sits under the guard's left half so three switches fit at 375px. */
const RAIL_X = [344, 110, 548];
const BAY = { x: 150, y: 92 };

const WORDS: ActuatorWords = {
  on: "Firing",
  off: "Holding",
  frozen: "Press frozen",
};

const CABLES = [
  {
    index: GUARD,
    d: `M284 207 H222 Q210 207 210 195 V96 Q210 84 198 84 H${BAY.x}`,
  },
  {
    index: LEFT,
    d: `M84 220 H76 Q64 220 64 208 V112 Q64 100 76 100 H${BAY.x}`,
  },
  {
    index: RIGHT,
    // Runs behind the crown, which is drawn later, instead of along the frame's top edge.
    d: `M574 220 H590 Q602 220 602 208 V40 Q602 28 590 28 H${BAY.x + 12} Q${BAY.x} 28 ${BAY.x} 40 V${BAY.y}`,
  },
];
const CABLE_OUT = `M${BAY.x} 56 H284`;

/** Counts how often a flag has turned on since mount, so effects replay per event and never on load. */
function useRisingEdges(flag: boolean): number {
  const [seen, setSeen] = useState({ flag, count: 0 });
  if (seen.flag !== flag) {
    setSeen({ flag, count: flag ? seen.count + 1 : seen.count });
  }
  return seen.count;
}

function ButtonStation({
  x,
  pressed,
}: {
  x: number;
  pressed: boolean;
}): ReactElement {
  return (
    <g>
      <rect
        x={x - 6}
        y={232}
        width={12}
        height={100}
        className={styles.steel}
      />
      <path
        d={`M${x - 18} 206 a18 14 0 0 1 36 0 z`}
        className={cx(styles.cap, pressed && styles.capPressed)}
      />
      <rect
        x={x - 26}
        y={206}
        width={52}
        height={28}
        rx={4}
        className={styles.steelDeep}
      />
    </g>
  );
}

/**
 * Machine 2. A guard and two-hand buttons feed a parent circuit that calls another
 * author's AND module through REF. The press fires only when all three are on.
 */
export function PressScene({
  state,
  onToggleInput,
  bay,
  onBayActivate,
  bayActionLabel,
  announce,
  className,
}: MachineSceneProps): ReactElement {
  const ram = useActuator(state);
  const bits = RAIL_X.map((_, index) => state.inputs[index]?.bit ?? 0);
  const fired = ram.position === 1;
  const strikes = useRisingEdges(fired);
  const guardClosed = bits[GUARD] === 1;

  return (
    <MachineFrame
      name="Stamping press"
      state={state}
      bay={bay}
      announce={announce}
      className={className}
    >
      <SceneCanvas
        label="Stamping press: a guard, a left and a right button, a logic bay and the press head"
        overlay={
          <>
            <Placed
              x={BAY.x}
              y={BAY.y}
              interactive={onBayActivate !== undefined}
            >
              <LogicBay
                contents={bay}
                noSignal={ram.status === "no-signal"}
                onActivate={onBayActivate}
                actionLabel={bayActionLabel}
              />
            </Placed>
            <Placed x={PRESS_X} y={42}>
              <ActuatorTag view={ram} words={WORDS} compact />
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
          d={CABLE_OUT}
          value={ram.signal}
          fault={ram.status === "mismatch"}
          delayMs={OUTPUT_CABLE_DELAY_MS}
        />

        {BUTTONS.map((button) => (
          <ButtonStation
            key={button.index}
            x={button.x}
            pressed={bits[button.index] === 1}
          />
        ))}

        <rect
          x={288}
          y={300}
          width={184}
          height={32}
          className={styles.steelDeep}
        />
        <rect
          x={298}
          y={276}
          width={164}
          height={24}
          className={styles.steel}
        />
        <rect
          x={334}
          y={266}
          width={92}
          height={10}
          className={styles.steelDeep}
        />
        <rect x={300} y={66} width={16} height={210} className={styles.steel} />
        <rect x={444} y={66} width={16} height={210} className={styles.steel} />
        <rect
          x={284}
          y={196}
          width={16}
          height={22}
          rx={3}
          className={styles.steelDeep}
        />

        <rect
          x={348}
          y={230}
          width={64}
          height={36}
          rx={2}
          className={styles.kraft}
        />
        <rect
          x={376}
          y={230.75}
          width={8}
          height={34.5}
          className={styles.tape}
        />
        <rect
          x={348}
          y={230}
          width={64}
          height={36}
          rx={2}
          className={styles.line}
        />

        {fired && strikes > 0 ? (
          <path
            key={strikes}
            d="M338 236 l-12 -6 M336 248 h-14 M422 236 l12 -6 M424 248 h14"
            className={styles.impact}
            style={{ animationDelay: `${ACTUATOR_DELAY_MS + 210}ms` }}
          />
        ) : null}

        <g
          className={cx(styles.ram, fired && styles.ramFired)}
          style={{ transitionDelay: `${ACTUATOR_DELAY_MS}ms` }}
        >
          <rect
            x={372}
            y={16}
            width={16}
            height={110}
            className={styles.steel}
          />
          <rect
            x={330}
            y={124}
            width={100}
            height={34}
            rx={3}
            className={styles.steelDeep}
          />
          <rect
            x={338}
            y={152}
            width={84}
            height={6}
            className={styles.steel}
          />
        </g>

        <g className={cx(styles.guard, !guardClosed && styles.guardOpen)}>
          <rect
            x={322}
            y={160}
            width={116}
            height={102}
            rx={4}
            className={styles.glass}
          />
          <path
            d="M336 178 l14 -10 M336 192 l28 -20"
            className={styles.detail}
          />
          <rect
            x={366}
            y={254}
            width={28}
            height={6}
            rx={3}
            className={styles.steel}
          />
          <circle
            cx={334}
            cy={250}
            r={4}
            className={cx(styles.lamp, guardClosed && styles.lampHi)}
          />
        </g>

        <rect x={360} y={70} width={40} height={20} className={styles.steel} />
        <rect
          x={284}
          y={14}
          width={192}
          height={56}
          rx={6}
          className={styles.steelDeep}
        />

        {ram.status === "preview" ? (
          <rect
            x={274}
            y={12}
            width={212}
            height={324}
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
