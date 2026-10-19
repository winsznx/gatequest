/**
 * Parcel motion for the belt scenes, in scene (viewBox) units. Pure step functions mutate a
 * small simulation object once per animation frame; React never re-renders for motion.
 */

/** The output cable starts once the input cable has reached the logic bay. */
export const OUTPUT_CABLE_DELAY_MS = 120;

/** Actuators move once the output cable has carried the new value to them. */
export const ACTUATOR_DELAY_MS = 160;

const SPEED = 140;

/** Dash period of the belt tread; offsets wrap on it so the stripes never jump. */
export const TREAD_PERIOD = 16;

export interface GateParcel {
  /** Left edge of the parcel. */
  x: number;
  live: boolean;
}

export interface GateBelt {
  parcels: GateParcel[];
  treadOffset: number;
  doorOpen: boolean;
  doorChangedAt: number;
}

export const GATE_BELT = {
  parcelWidth: 46,
  entryX: -56,
  /** A waiting parcel's left edge: its right edge sits just before the door panel. */
  stopX: 464,
  /** Right edge of the door panel; past it a parcel is through the doorway. */
  doorwayEndX: 546,
  exitX: 660,
  spacing: 170,
  queueGap: 12,
  /** Lets a parcel caught in the doorway clear it before the closing door reaches it. */
  doorwaySpeedFactor: 3,
  /** The door must rise above parcel height before the next parcel moves under it. */
  openClearMs: ACTUATOR_DELAY_MS + 90,
} as const;

export function createGateBelt(pool: number, doorOpen: boolean): GateBelt {
  return {
    parcels: Array.from({ length: pool }, () => ({
      x: GATE_BELT.entryX,
      live: false,
    })),
    treadOffset: 0,
    doorOpen,
    doorChangedAt: Number.NEGATIVE_INFINITY,
  };
}

interface GateStep {
  doorOpen: boolean;
  /** The machine stopped (results disagree): nothing moves. */
  stopped: boolean;
  now: number;
  deltaMs: number;
}

/** Advances the belt; returns true when anything moved. */
export function stepGateBelt(belt: GateBelt, step: GateStep): boolean {
  if (step.doorOpen !== belt.doorOpen) {
    belt.doorOpen = step.doorOpen;
    belt.doorChangedAt = step.now;
  }
  if (step.stopped || step.deltaMs <= 0) return false;

  const passable =
    belt.doorOpen && step.now - belt.doorChangedAt >= GATE_BELT.openClearMs;
  const distance = (SPEED * step.deltaMs) / 1000;
  const live = belt.parcels
    .filter((parcel) => parcel.live)
    .sort((a, b) => b.x - a.x);

  let moved = false;
  let limit = Number.POSITIVE_INFINITY;
  for (const parcel of live) {
    const inDoorway =
      parcel.x > GATE_BELT.stopX && parcel.x < GATE_BELT.doorwayEndX;
    let next =
      parcel.x +
      (inDoorway && !belt.doorOpen
        ? distance * GATE_BELT.doorwaySpeedFactor
        : distance);
    if (!passable && parcel.x <= GATE_BELT.stopX)
      next = Math.min(next, GATE_BELT.stopX);
    next = Math.min(next, limit);
    if (next > parcel.x) {
      parcel.x = next;
      moved = true;
    }
    limit = parcel.x - GATE_BELT.parcelWidth - GATE_BELT.queueGap;
    if (parcel.x > GATE_BELT.exitX) parcel.live = false;
  }

  const tail = live.filter((parcel) => parcel.live).at(-1);
  if (tail === undefined || tail.x >= GATE_BELT.entryX + GATE_BELT.spacing) {
    const free = belt.parcels.find((parcel) => !parcel.live);
    if (free) {
      free.x = GATE_BELT.entryX;
      free.live = true;
      moved = true;
    }
  }

  if (moved) belt.treadOffset = (belt.treadOffset + distance) % TREAD_PERIOD;
  return moved;
}

export type DiverterRoute = "straight" | "right";

export interface DiverterParcel {
  /** Distance travelled since entering the belt. */
  s: number;
  live: boolean;
  /** Decided when the parcel reaches the flap; null before that. */
  route: DiverterRoute | null;
}

export interface DiverterBelt {
  parcels: DiverterParcel[];
  treadOffset: number;
  route: DiverterRoute;
  previousRoute: DiverterRoute;
  routeChangedAt: number;
}

export const DIVERTER_BELT = {
  parcelSize: 34,
  entryX: -40,
  laneY: 226,
  forkX: 372,
  rightLaneY: 316,
  bendX: 516,
  exitX: 680,
  spacing: 150,
  /** Parcels follow a new flap position only once the flap has mostly swung over. */
  flapSettleMs: ACTUATOR_DELAY_MS + 150,
} as const;

const DIAGONAL = Math.hypot(
  DIVERTER_BELT.bendX - DIVERTER_BELT.forkX,
  DIVERTER_BELT.rightLaneY - DIVERTER_BELT.laneY,
);

export function createDiverterBelt(
  pool: number,
  route: DiverterRoute,
): DiverterBelt {
  return {
    parcels: Array.from({ length: pool }, () => ({
      s: 0,
      live: false,
      route: null,
    })),
    treadOffset: 0,
    route,
    previousRoute: route,
    routeChangedAt: Number.NEGATIVE_INFINITY,
  };
}

/** Centre of a parcel `s` units along its route. */
export function diverterPoint(
  s: number,
  route: DiverterRoute | null,
): { x: number; y: number } {
  const x = DIVERTER_BELT.entryX + s;
  if (x <= DIVERTER_BELT.forkX || route !== "right")
    return { x, y: DIVERTER_BELT.laneY };
  const along = x - DIVERTER_BELT.forkX;
  if (along <= DIAGONAL) {
    const t = along / DIAGONAL;
    return {
      x: DIVERTER_BELT.forkX + (DIVERTER_BELT.bendX - DIVERTER_BELT.forkX) * t,
      y:
        DIVERTER_BELT.laneY +
        (DIVERTER_BELT.rightLaneY - DIVERTER_BELT.laneY) * t,
    };
  }
  return {
    x: DIVERTER_BELT.bendX + (along - DIAGONAL),
    y: DIVERTER_BELT.rightLaneY,
  };
}

interface DiverterStep {
  route: DiverterRoute;
  /** The machine stopped (results disagree): nothing moves. */
  stopped: boolean;
  now: number;
  deltaMs: number;
}

export function stepDiverterBelt(
  belt: DiverterBelt,
  step: DiverterStep,
): boolean {
  if (step.route !== belt.route) {
    belt.previousRoute = belt.route;
    belt.route = step.route;
    belt.routeChangedAt = step.now;
  }
  if (step.stopped || step.deltaMs <= 0) return false;
  const distance = (SPEED * step.deltaMs) / 1000;
  const forkS = DIVERTER_BELT.forkX - DIVERTER_BELT.entryX;
  const flapRoute =
    step.now - belt.routeChangedAt >= DIVERTER_BELT.flapSettleMs
      ? belt.route
      : belt.previousRoute;

  let tail: DiverterParcel | undefined;
  for (const parcel of belt.parcels) {
    if (!parcel.live) continue;
    parcel.s += distance;
    if (parcel.route === null && parcel.s >= forkS) parcel.route = flapRoute;
    const point = diverterPoint(parcel.s, parcel.route);
    if (point.x - DIVERTER_BELT.parcelSize / 2 > DIVERTER_BELT.exitX) {
      parcel.live = false;
      continue;
    }
    if (tail === undefined || parcel.s < tail.s) tail = parcel;
  }

  if (tail === undefined || tail.s >= DIVERTER_BELT.spacing) {
    const free = belt.parcels.find((parcel) => !parcel.live);
    if (free) {
      free.s = 0;
      free.route = null;
      free.live = true;
    }
  }

  belt.treadOffset = (belt.treadOffset + distance) % TREAD_PERIOD;
  return true;
}
