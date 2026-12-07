"use client";

import { type ReactElement, type Ref, useId, useRef, useState } from "react";
import { cx } from "@/components/ui/class-names";
import {
  ActuatorTag,
  ControlRail,
  RailSlot,
  SensorSwitch,
} from "./control-rail";
import {
  ACTUATOR_DELAY_MS,
  createGateBelt,
  GATE_BELT,
  type GateBelt,
  OUTPUT_CABLE_DELAY_MS,
  stepGateBelt,
} from "./conveyor";
import { LogicBay } from "./logic-bay";
import { MachineFrame } from "./machine-frame";
import { Placed, PostPlate, SceneCanvas } from "./scene-canvas";
import { styles } from "./scene-styles";
import { SignalCable } from "./signal-cable";
import type { MachineSceneProps } from "./types";
import {
  type ActuatorView,
  type ActuatorWords,
  useActuator,
} from "./use-actuator";
import { useAnimationFrame } from "./use-animation-frame";
import { usePageVisible } from "./use-page-visible";
import { useReducedMotion } from "./use-reduced-motion";

const SENSORS = [
  { x: 96, letter: "A" },
  { x: 256, letter: "B" },
] as const;
const BAY = { x: 370, y: 92 };
const DOOR_X = 530;
const BELT_TOP = 286;
const PARCEL = { width: GATE_BELT.parcelWidth, height: 34 };
const PARCEL_Y = BELT_TOP - PARCEL.height;
/** Where a parcel rests once it is through the door, for reduced motion. */
const THROUGH_X = 572;
const POOL_IDS = ["p0", "p1", "p2"];
const SLATS = [167, 180, 193, 206, 219, 232, 245, 258];

const WORDS: ActuatorWords = {
  on: "Gate open",
  off: "Gate closed",
  frozen: "Gate waiting",
};

const CABLE_A = `M${SENSORS[0].x} 176 V96 Q${SENSORS[0].x} 84 ${SENSORS[0].x + 12} 84 H${BAY.x}`;
const CABLE_B = `M${SENSORS[1].x} 176 V116 Q${SENSORS[1].x} 104 ${SENSORS[1].x + 12} 104 H${BAY.x}`;
const CABLE_OUT = `M${BAY.x} 96 H${DOOR_X - 12} Q${DOOR_X} 96 ${DOOR_X} 108 V124`;

function Parcel(): ReactElement {
  return (
    <>
      <rect
        width={PARCEL.width}
        height={PARCEL.height}
        rx={2}
        className={styles.kraft}
      />
      <rect
        x={19}
        y={0.75}
        width={8}
        height={PARCEL.height - 1.5}
        className={styles.tape}
      />
      <rect
        width={PARCEL.width}
        height={PARCEL.height}
        rx={2}
        className={styles.line}
      />
    </>
  );
}

function Tread({ lineRef }: { lineRef?: Ref<SVGLineElement> }): ReactElement {
  return (
    <line
      ref={lineRef}
      x1={-2}
      x2={642}
      y1={BELT_TOP + 5}
      y2={BELT_TOP + 5}
      strokeWidth={10}
      strokeDasharray="3 13"
      className={styles.tread}
    />
  );
}

interface TrafficProps {
  doorOpen: boolean;
  stopped: boolean;
}

/**
 * Parcels on the belt. They queue at a shut door and only move while travelling. Once a
 * shut door or a stopped machine has brought every parcel to rest, the frame loop sleeps
 * until the door or the machine changes.
 */
function GateTraffic({ doorOpen, stopped }: TrafficProps): ReactElement {
  const reduceMotion = useReducedMotion();
  const visible = usePageVisible();
  const belt = useRef<GateBelt | null>(null);
  const slots = useRef<(SVGGElement | null)[]>([]);
  const tread = useRef<SVGLineElement | null>(null);
  const situation = `${doorOpen}:${stopped}`;
  /** The door and machine state the belt came to rest in; it sleeps while they hold. */
  const [restingIn, setRestingIn] = useState<string | null>(null);

  useAnimationFrame(
    (deltaMs, now) => {
      belt.current ??= createGateBelt(POOL_IDS.length, doorOpen);
      const sim = belt.current;
      if (!stepGateBelt(sim, { doorOpen, stopped, now, deltaMs })) {
        // An open door always lets the next parcel through, so only a shut door or a stopped
        // machine can hold the belt still for good. The first frame has no time to move in.
        if (stopped || (!doorOpen && deltaMs > 0)) setRestingIn(situation);
        return;
      }
      sim.parcels.forEach((parcel, index) => {
        const slot = slots.current[index];
        if (!slot) return;
        slot.style.visibility = parcel.live ? "visible" : "hidden";
        slot.setAttribute(
          "transform",
          `translate(${parcel.x.toFixed(2)} ${PARCEL_Y})`,
        );
      });
      tread.current?.setAttribute(
        "stroke-dashoffset",
        (-sim.treadOffset).toFixed(2),
      );
    },
    !reduceMotion && visible && restingIn !== situation,
  );

  if (reduceMotion) {
    return (
      <>
        <Tread />
        <g
          transform={`translate(${doorOpen ? THROUGH_X : GATE_BELT.stopX} ${PARCEL_Y})`}
        >
          <Parcel />
        </g>
      </>
    );
  }

  return (
    <>
      <Tread lineRef={tread} />
      {POOL_IDS.map((id, index) => (
        <g
          key={id}
          ref={(node) => {
            slots.current[index] = node;
          }}
          className={styles.parcelSlot}
        >
          <Parcel />
        </g>
      ))}
    </>
  );
}

function lampClass(view: ActuatorView): string | undefined {
  if (view.status === "mismatch") return styles.lampFault;
  if (view.frozen) return styles.lampCaution;
  return view.position === 1 ? styles.lampHi : undefined;
}

/**
 * Mission 1. Parcels ride a belt past sensor posts A and B; the logic bay decides whether
 * the door lifts. Output 1 opens the door, 0 keeps it shut, null freezes it.
 */
export function LoadingGateScene({
  state,
  onToggleInput,
  bay,
  onBayActivate,
  bayActionLabel,
  announce,
  readouts,
  className,
}: MachineSceneProps): ReactElement {
  const door = useActuator(state);
  const clipId = useId();
  const bits = SENSORS.map((_, index) => state.inputs[index]?.bit ?? 0);
  const open = door.position === 1;

  return (
    <MachineFrame
      name="Loading gate"
      state={state}
      bay={bay}
      announce={announce}
      readouts={readouts}
      className={className}
    >
      <SceneCanvas
        label="Loading gate: a conveyor with sensor posts A and B, a logic bay and a door"
        overlay={
          <>
            {SENSORS.map((sensor) => (
              <PostPlate
                key={sensor.letter}
                x={sensor.x}
                y={246}
                letter={sensor.letter}
              />
            ))}
            <Placed
              x={BAY.x}
              y={BAY.y}
              interactive={onBayActivate !== undefined}
            >
              <LogicBay
                contents={bay}
                noSignal={door.status === "no-signal"}
                onActivate={onBayActivate}
                actionLabel={bayActionLabel}
              />
            </Placed>
          </>
        }
      >
        <defs>
          <clipPath id={clipId}>
            <rect x={500} y={124} width={80} height={180} />
          </clipPath>
        </defs>

        <rect
          x={0}
          y={332}
          width={640}
          height={28}
          className={styles.floorBand}
        />
        <line x1={0} x2={640} y1={332} y2={332} className={styles.line} />
        {SENSORS.map((sensor) => (
          <line
            key={sensor.letter}
            x1={sensor.x}
            x2={sensor.x}
            y1={312}
            y2={360}
            className={styles.conduit}
          />
        ))}

        <rect
          x={362}
          y={120}
          width={16}
          height={176}
          className={styles.steel}
        />
        <rect
          x={562}
          y={154}
          width={10}
          height={142}
          className={styles.steel}
        />
        {SENSORS.map((sensor, index) => (
          <g key={sensor.letter}>
            <rect
              x={sensor.x - 5}
              y={206}
              width={10}
              height={90}
              className={styles.steel}
            />
            <rect
              x={sensor.x - 17}
              y={176}
              width={34}
              height={30}
              rx={5}
              className={styles.steelDeep}
            />
            {bits[index] === 1 ? (
              <circle cx={sensor.x} cy={191} r={13} className={styles.glow} />
            ) : null}
            <circle
              cx={sensor.x}
              cy={191}
              r={7}
              className={cx(styles.lamp, bits[index] === 1 && styles.lampHi)}
            />
          </g>
        ))}

        <SignalCable d={CABLE_A} value={bits[0] ?? 0} />
        <SignalCable d={CABLE_B} value={bits[1] ?? 0} />
        <SignalCable
          d={CABLE_OUT}
          value={door.signal}
          fault={door.status === "mismatch"}
          delayMs={OUTPUT_CABLE_DELAY_MS}
        />

        <rect
          x={-2}
          y={BELT_TOP}
          width={644}
          height={10}
          className={styles.steelDeep}
        />
        <rect
          x={-2}
          y={BELT_TOP + 10}
          width={644}
          height={16}
          className={styles.steel}
        />
        {[40, 200, 330, 600].map((x) => (
          <rect
            key={x}
            x={x}
            y={312}
            width={10}
            height={20}
            className={styles.steelDeep}
          />
        ))}

        <GateTraffic doorOpen={open} stopped={door.status === "mismatch"} />

        <g clipPath={`url(#${clipId})`}>
          <g
            className={cx(styles.door, open && styles.doorOpen)}
            style={{ transitionDelay: `${ACTUATOR_DELAY_MS}ms` }}
          >
            <rect
              x={514}
              y={154}
              width={32}
              height={BELT_TOP - 154}
              className={styles.steel}
            />
            {SLATS.map((y) => (
              <line
                key={y}
                x1={516}
                x2={544}
                y1={y}
                y2={y}
                className={styles.detail}
              />
            ))}
            <rect
              x={514}
              y={BELT_TOP - 8}
              width={32}
              height={8}
              className={styles.steelDeep}
            />
          </g>
        </g>
        <rect
          x={504}
          y={124}
          width={72}
          height={30}
          rx={4}
          className={styles.steelDeep}
        />
        {[514, 521, 528].map((x) => (
          <line
            key={x}
            x1={x}
            x2={x}
            y1={132}
            y2={146}
            className={styles.detail}
          />
        ))}
        <circle
          cx={560}
          cy={139}
          r={5}
          className={cx(styles.lamp, lampClass(door))}
        />

        {door.status === "preview" ? (
          <rect
            x={494}
            y={112}
            width={92}
            height={190}
            rx={8}
            className={styles.previewOutline}
          />
        ) : null}
      </SceneCanvas>

      <ControlRail>
        {SENSORS.map((sensor, index) => {
          const input = state.inputs[index];
          if (!input) return null;
          return (
            <RailSlot key={sensor.letter} x={sensor.x}>
              <SensorSwitch
                label={input.label}
                on={input.bit === 1}
                onToggle={() => onToggleInput(index)}
              />
            </RailSlot>
          );
        })}
        <RailSlot x={DOOR_X}>
          <ActuatorTag view={door} words={WORDS} />
        </RailSlot>
      </ControlRail>
    </MachineFrame>
  );
}
