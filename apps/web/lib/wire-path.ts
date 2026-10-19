import type { Circuit, CircuitNode, Point } from "@gatequest/logic";
import { pinKey } from "@gatequest/logic";
import {
  GRID,
  nodeFootprint,
  pinPosition,
  type Rect,
  snap,
} from "./editor-geometry";

/**
 * Orthogonal wire routing for the wiring board. Pure geometry: callers pass pin
 * anchors and node boxes in world units and get polylines back.
 */

export interface WireRequest {
  id: string;
  /** Wires that share a source pin form one net and share a vertical trunk. */
  net: string;
  from: Point;
  to: Point;
  /** Boxes of the source and target parts, so backward wires detour around them. */
  fromBox?: Rect;
  toBox?: Rect;
}

export interface Junction {
  net: string;
  point: Point;
}

export interface RoutedWires {
  paths: Record<string, Point[]>;
  /** T-junctions where a net branches, drawn as dots so crossings read as unconnected. */
  junctions: Junction[];
}

/** Shortest horizontal run out of an output pin or into an input pin. */
const STUB = GRID;
/** Spacing between parallel trunks of different nets. */
const LANE = GRID;

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

function floorToGrid(value: number): number {
  return Math.floor(value / GRID) * GRID || 0;
}

function ceilToGrid(value: number): number {
  return Math.ceil(value / GRID) * GRID || 0;
}

/** A target far enough right of its source for a three-segment route. */
export function isForward(from: Point, to: Point): boolean {
  return to.x - from.x >= 2 * STUB;
}

function collinear(a: Point, b: Point, c: Point): boolean {
  return (a.x === b.x && b.x === c.x) || (a.y === b.y && b.y === c.y);
}

/** Drops repeated points and the middle point of any straight run. */
export function simplifyPath(points: readonly Point[]): Point[] {
  const result: Point[] = [];
  for (const point of points) {
    const last = result.at(-1);
    if (last && last.x === point.x && last.y === point.y) continue;
    const beforeLast = result.at(-2);
    if (last && beforeLast && collinear(beforeLast, last, point)) {
      result[result.length - 1] = point;
      continue;
    }
    result.push(point);
  }
  return result;
}

function trunkRoute(from: Point, to: Point, trunkX: number): Point[] {
  return simplifyPath([
    from,
    { x: trunkX, y: from.y },
    { x: trunkX, y: to.y },
    to,
  ]);
}

/**
 * The y of the horizontal run that carries a backward wire from the right of
 * its source to the left of its target: through the gap between the two parts
 * when there is room, otherwise above or below both, whichever is shorter.
 */
function detourY(from: Point, to: Point, fromBox?: Rect, toBox?: Rect): number {
  const boxes = [fromBox, toBox].filter(
    (box): box is Rect => box !== undefined,
  );
  const candidates: number[] = [];

  if (fromBox && toBox) {
    const [upper, lower] =
      fromBox.y <= toBox.y ? [fromBox, toBox] : [toBox, fromBox];
    const gapTop = upper.y + upper.height;
    const gapBottom = lower.y;
    const middle = snap((gapTop + gapBottom) / 2);
    if (
      gapBottom - gapTop >= 2 * GRID &&
      middle > gapTop &&
      middle < gapBottom
    ) {
      candidates.push(middle);
    }
  } else if (Math.abs(from.y - to.y) >= 4 * GRID) {
    candidates.push(snap((from.y + to.y) / 2));
  }

  const top = Math.min(from.y, to.y, ...boxes.map((box) => box.y));
  const bottom = Math.max(
    from.y,
    to.y,
    ...boxes.map((box) => box.y + box.height),
  );
  candidates.push(floorToGrid(top - GRID), ceilToGrid(bottom + GRID));

  const cost = (y: number): number => Math.abs(from.y - y) + Math.abs(to.y - y);
  return candidates.reduce((best, y) => (cost(y) < cost(best) ? y : best));
}

function detourRoute(
  from: Point,
  to: Point,
  fromBox?: Rect,
  toBox?: Rect,
): Point[] {
  const outX = from.x + STUB;
  const inX = to.x - STUB;
  const y = detourY(from, to, fromBox, toBox);
  return simplifyPath([
    from,
    { x: outX, y: from.y },
    { x: outX, y },
    { x: inX, y },
    { x: inX, y: to.y },
    to,
  ]);
}

/** One wire on its own, as used for the preview while a connection is being made. */
export function routeWire(
  from: Point,
  to: Point,
  fromBox?: Rect,
  toBox?: Rect,
): Point[] {
  if (!isForward(from, to)) return detourRoute(from, to, fromBox, toBox);
  const trunkX = clamp(snap((from.x + to.x) / 2), from.x + STUB, to.x - STUB);
  return trunkRoute(from, to, trunkX);
}

/**
 * Points on a trunk where three or more segments meet. A point is counted for
 * the trunk running above it, below it, the source entering from the left and
 * any target leaving to the right.
 */
export function trunkJunctions(
  trunkX: number,
  sourceY: number,
  targetYs: readonly number[],
): Point[] {
  if (targetYs.length < 2) return [];
  const ys = [...new Set([sourceY, ...targetYs])].sort((a, b) => a - b);
  const top = ys[0] ?? sourceY;
  const bottom = ys.at(-1) ?? sourceY;
  return ys
    .filter((y) => {
      const degree =
        Number(y > top) +
        Number(y < bottom) +
        Number(y === sourceY) +
        Number(targetYs.includes(y));
      return degree >= 3;
    })
    .map((y) => ({ x: trunkX, y }));
}

interface Trunk {
  net: string;
  from: Point;
  x: number;
  low: number;
  high: number;
}

function groupBy<T, K>(items: readonly T[], key: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const k = key(item);
    const group = groups.get(k);
    if (group) group.push(item);
    else groups.set(k, [item]);
  }
  return groups;
}

/**
 * Routes every wire of a circuit. Forward wires of one net share a trunk midway
 * between the source and its nearest target. Trunks of different nets that
 * would sit on the same x are spread one grid step apart so two nets never run
 * on top of each other, which would read as a short.
 */
export function routeWires(requests: readonly WireRequest[]): RoutedWires {
  const nets = groupBy(requests, (request) => request.net);

  const trunks: Trunk[] = [];
  for (const [net, wires] of nets) {
    const source = wires[0]?.from;
    const forward = wires.filter((wire) => isForward(wire.from, wire.to));
    if (!source || forward.length === 0) continue;
    const nearest = Math.min(...forward.map((wire) => wire.to.x));
    const low = source.x + STUB;
    const high = nearest - STUB;
    trunks.push({
      net,
      from: source,
      x: clamp(snap((source.x + nearest) / 2), low, high),
      low,
      high,
    });
  }

  const trunkX = new Map<string, number>();
  for (const group of groupBy(trunks, (trunk) => trunk.x).values()) {
    group.sort(
      (a, b) =>
        a.from.y - b.from.y ||
        a.from.x - b.from.x ||
        a.net.localeCompare(b.net),
    );
    const middle = Math.floor((group.length - 1) / 2);
    group.forEach((trunk, i) => {
      trunkX.set(
        trunk.net,
        clamp(trunk.x + (i - middle) * LANE, trunk.low, trunk.high),
      );
    });
  }

  const paths: Record<string, Point[]> = {};
  const junctions: Junction[] = [];
  for (const [net, wires] of nets) {
    const x = trunkX.get(net);
    const forwardYs: number[] = [];
    for (const wire of wires) {
      if (x !== undefined && isForward(wire.from, wire.to)) {
        paths[wire.id] = trunkRoute(wire.from, wire.to, x);
        forwardYs.push(wire.to.y);
      } else {
        paths[wire.id] = detourRoute(
          wire.from,
          wire.to,
          wire.fromBox,
          wire.toBox,
        );
      }
    }
    const source = wires[0]?.from;
    if (x !== undefined && source) {
      for (const point of trunkJunctions(x, source.y, forwardYs)) {
        junctions.push({ net, point });
      }
    }
  }
  return { paths, junctions };
}

export function toPathData(points: readonly Point[]): string {
  return points
    .map((point, i) => `${i === 0 ? "M" : "L"}${point.x} ${point.y}`)
    .join(" ");
}

/**
 * Routing requests for every wire whose two ends exist, with each part drawn
 * where `positionOf` puts it (the board passes a dragged part's live position).
 */
export function circuitWireRequests(
  circuit: Circuit,
  positionOf: (node: CircuitNode) => Point = (node) => node.position,
): WireRequest[] {
  const byId = new Map(circuit.nodes.map((node) => [node.id, node]));
  return circuit.wires.flatMap((wire) => {
    const fromNode = byId.get(wire.from.node);
    const toNode = byId.get(wire.to.node);
    if (!fromNode || !toNode) return [];
    const fromOrigin = positionOf(fromNode);
    const toOrigin = positionOf(toNode);
    const from = pinPosition(fromNode, wire.from.pin, fromOrigin);
    const to = pinPosition(toNode, wire.to.pin, toOrigin);
    if (!from || !to) return [];
    return [
      {
        id: wire.id,
        net: pinKey(wire.from),
        from,
        to,
        fromBox: nodeFootprint(fromNode, fromOrigin),
        toBox: nodeFootprint(toNode, toOrigin),
      },
    ];
  });
}

/** A thin box around each segment of a route, for keeping new parts off wires. */
export function segmentBoxes(points: readonly Point[]): Rect[] {
  return points.slice(1).flatMap((end, i) => {
    const start = points[i];
    if (!start) return [];
    return [
      {
        x: Math.min(start.x, end.x) - 1,
        y: Math.min(start.y, end.y) - 1,
        width: Math.abs(start.x - end.x) + 2,
        height: Math.abs(start.y - end.y) + 2,
      },
    ];
  });
}
