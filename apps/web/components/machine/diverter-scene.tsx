"use client";

import { type ReactElement, type RefObject, useId, useRef } from "react";
import { cx } from "@/components/ui/class-names";
import {
  ActuatorTag,
  ControlRail,
  RailSlot,
  SensorSwitch,
} from "./control-rail";
import {
  ACTUATOR_DELAY_MS,
  createDiverterBelt,
  DIVERTER_BELT,
  type DiverterBelt,
  diverterPoint,
  OUTPUT_CABLE_DELAY_MS,
  stepDiverterBelt,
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
const BAY = { x: 250, y: 86 };
const PIVOT = { x: DIVERTER_BELT.forkX, y: DIVERTER_BELT.laneY - 28 };
const TAG_X = 560;
const HALF = DIVERTER_BELT.parcelSize / 2;
const POOL_IDS = ["p0", "p1", "p2", "p3"];

const LANE_MAIN = `M-20 ${DIVERTER_BELT.laneY} H660`;
const LANE_RIGHT = `M${DIVERTER_BELT.forkX} ${DIVERTER_BELT.laneY} L${DIVERTER_BELT.bendX} ${DIVERTER_BELT.rightLaneY} H660`;

/** Reduced motion shows one parcel already sent the way the flap points. */
const RESTING = {
  straight: { x: 480, y: DIVERTER_BELT.laneY },
  right: { x: 568, y: DIVERTER_BELT.rightLaneY },
};

const WORDS: ActuatorWords = {
  on: "Flap right",
  off: "Flap straight",
  frozen: "Flap waiting",
};

const CABLE_A = `M${SENSORS[0].x} 176 V98 Q${SENSORS[0].x} 86 ${SENSORS[0].x + 12} 86 H${BAY.x}`;
const CABLE_B = `M${SENSORS[1].x} 176 V100`;
const CABLE_OUT = `M${BAY.x} 90 H${PIVOT.x - 12} Q${PIVOT.x} 90 ${PIVOT.x} 102 V172`;

function Parcel(): ReactElement {
  const size = DIVERTER_BELT.parcelSize;
  return (
    <>
      <rect width={size} height={size} rx={2} className={styles.kraft} />
      <rect
        x={size / 2 - 3}
        y={0.75}
        width={6}
        height={size - 1.5}
        className={styles.tape}
      />
      <rect width={size} height={size} rx={2} className={styles.line} />
    </>
  );
}

interface TrafficProps {
  route: "straight" | "right";
  stopped: boolean;
  treadMain: RefObject<SVGPathElement | null>;
  treadRight: RefObject<SVGPathElement | null>;
}

function DiverterTraffic({
  route,
  stopped,
  treadMain,
  treadRight,
}: TrafficProps): ReactElement {
  const reduceMotion = useReducedMotion();
  const visible = usePageVisible();
  const belt = useRef<DiverterBelt | null>(null);
  const slots = useRef<(SVGGElement | null)[]>([]);

  useAnimationFrame((deltaMs, now) => {
    belt.current ??= createDiverterBelt(POOL_IDS.length, route);
    const sim = belt.current;
    if (!stepDiverterBelt(sim, { route, stopped, now, deltaMs })) return;
    sim.parcels.forEach((parcel, index) => {
      const slot = slots.current[index];
      if (!slot) return;
      slot.style.visibility = parcel.live ? "visible" : "hidden";
      const point = diverterPoint(parcel.s, parcel.route);
      slot.setAttribute(
        "transform",
        `translate(${(point.x - HALF).toFixed(2)} ${(point.y - HALF).toFixed(2)})`,
      );
    });
    const offset = (-sim.treadOffset).toFixed(2);
    treadMain.current?.setAttribute("stroke-dashoffset", offset);
    treadRight.current?.setAttribute("stroke-dashoffset", offset);
  }, !reduceMotion && visible);

  if (reduceMotion) {
    const resting = RESTING[route];
    return (
      <g transform={`translate(${resting.x - HALF} ${resting.y - HALF})`}>
        <Parcel />
      </g>
    );
  }

  return (
    <>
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
 * Mission 2, seen from above. Sensors A and B read each parcel; output 1 swings the flap
 * and sends the parcel to the right lane, 0 lets it run straight on, null freezes the flap.
 */
export function DiverterScene({
  state,
  onToggleInput,
  bay,
  onBayActivate,
  bayActionLabel,
  announce,
  className,
}: MachineSceneProps): ReactElement {
  const flap = useActuator(state);
  const gridId = useId();
  const treadMain = useRef<SVGPathElement | null>(null);
  const treadRight = useRef<SVGPathElement | null>(null);
  const bits = SENSORS.map((_, index) => state.inputs[index]?.bit ?? 0);
  const right = flap.position === 1;

  return (
    <MachineFrame
      name="Diverter"
      state={state}
      bay={bay}
      announce={announce}
      className={className}
    >
      <SceneCanvas
        label="Diverter seen from above: a conveyor with sensors A and B, a logic bay and a flap that sends parcels straight on or to the right lane"
        overlay={
          <>
            {SENSORS.map((sensor) => (
              <PostPlate
                key={sensor.letter}
                x={sensor.x}
                y={286}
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
                noSignal={flap.status === "no-signal"}
                onActivate={onBayActivate}
                actionLabel={bayActionLabel}
              />
            </Placed>
          </>
        }
      >
        <defs>
          <pattern
            id={gridId}
            width={40}
            height={40}
            patternUnits="userSpaceOnUse"
          >
            <path d="M40 0 H0 V40" className={styles.floorGrid} />
          </pattern>
        </defs>
        <rect width={640} height={360} fill={`url(#${gridId})`} />
        {SENSORS.map((sensor) => (
          <line
            key={sensor.letter}
            x1={sensor.x}
            x2={sensor.x}
            y1={268}
            y2={360}
            className={styles.conduit}
          />
        ))}

        <path d={LANE_MAIN} className={styles.laneEdge} />
        <path d={LANE_RIGHT} className={styles.laneEdge} />
        <path d={LANE_MAIN} className={styles.laneSurface} />
        <path d={LANE_RIGHT} className={styles.laneSurface} />
        <path
          ref={treadMain}
          d={LANE_MAIN}
          strokeWidth={50}
          strokeDasharray="2.5 13.5"
          className={styles.tread}
        />
        <path
          ref={treadRight}
          d={LANE_RIGHT}
          strokeWidth={50}
          strokeDasharray="2.5 13.5"
          className={styles.tread}
        />

        {SENSORS.map((sensor, index) => (
          <g key={sensor.letter}>
            <rect
              x={sensor.x - 12}
              y={254}
              width={24}
              height={14}
              rx={3}
              className={styles.steel}
            />
            {bits[index] === 1 ? (
              <line
                x1={sensor.x}
                x2={sensor.x}
                y1={198}
                y2={254}
                className={styles.beam}
              />
            ) : null}
            <rect
              x={sensor.x - 14}
              y={176}
              width={28}
              height={22}
              rx={4}
              className={styles.steelDeep}
            />
            {bits[index] === 1 ? (
              <circle cx={sensor.x} cy={187} r={11} className={styles.glow} />
            ) : null}
            <circle
              cx={sensor.x}
              cy={187}
              r={6}
              className={cx(styles.lamp, bits[index] === 1 && styles.lampHi)}
            />
          </g>
        ))}

        <SignalCable d={CABLE_A} value={bits[0] ?? 0} />
        <SignalCable d={CABLE_B} value={bits[1] ?? 0} />
        <SignalCable
          d={CABLE_OUT}
          value={flap.signal}
          fault={flap.status === "mismatch"}
          delayMs={OUTPUT_CABLE_DELAY_MS}
        />

        <DiverterTraffic
          route={right ? "right" : "straight"}
          stopped={flap.status === "mismatch"}
          treadMain={treadMain}
          treadRight={treadRight}
        />

        <rect
          x={350}
          y={172}
          width={44}
          height={22}
          rx={4}
          className={styles.steelDeep}
        />
        <circle
          cx={384}
          cy={183}
          r={5}
          className={cx(styles.lamp, lampClass(flap))}
        />
        <g transform={`translate(${PIVOT.x} ${PIVOT.y})`}>
          <g
            className={cx(styles.flap, right && styles.flapRight)}
            style={{ transitionDelay: `${ACTUATOR_DELAY_MS}ms` }}
          >
            <rect
              x={-5}
              y={-4.5}
              width={102}
              height={9}
              rx={4.5}
              className={styles.steel}
            />
            <circle r={5.5} className={styles.steelDeep} />
          </g>
        </g>

        {flap.status === "preview" ? (
          <rect
            x={334}
            y={160}
            width={150}
            height={106}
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
        <RailSlot x={TAG_X}>
          <ActuatorTag view={flap} words={WORDS} />
        </RailSlot>
      </ControlRail>
    </MachineFrame>
  );
}
