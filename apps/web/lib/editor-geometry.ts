import type { Circuit, CircuitNode, PinName, Point } from "@gatequest/logic";
import { pinsOf } from "@gatequest/logic";

/** Editor grid pitch in world units. Node positions and pins land on it. */
export const GRID = 12;

export interface Size {
  width: number;
  height: number;
}

export interface Rect extends Point, Size {}

export interface NodeGeometry extends Size {
  /** Pin anchor offsets relative to the node position, keyed by pin name. */
  pins: Record<PinName, Point>;
}

const PIN_PITCH = 2 * GRID;
const NAND_WIDTH = 6 * GRID;
const BODY_HEIGHT = 4 * GRID;
/** Room under a NAND symbol for its "NAND 2" caption. */
const NAND_CAPTION_SPACE = 2 * GRID;

/** Short horizontal lead between a terminal or chip body and its pin. */
export const LEAD = GRID;
/** Length of the pointed end of an INPUT/OUTPUT terminal flag. */
export const TERMINAL_TIP = GRID;
/** Chip legs reach this far out of the body on each side. */
export const CHIP_LEG = GRID;
export const LABEL_MAX_CHARS = 20;

const LABEL_CHAR_WIDTH = 6.8;
const CHIP_LABEL_CHAR_WIDTH = 7.4;
const PIN_NAME_CHAR_WIDTH = 6;

const MIN_VIEW_WIDTH = 10 * GRID;
const MAX_VIEW_WIDTH = 500 * GRID;
const FIT_PADDING = 4 * GRID;
const MIN_FIT: Size = { width: 30 * GRID, height: 20 * GRID };
const PLACEMENT_GAP = 4 * GRID;
const MAX_PLACEMENT_ROWS = 400;

export function snap(value: number): number {
  return Math.round(value / GRID) * GRID || 0;
}

export function snapPoint(point: Point): Point {
  return { x: snap(point.x), y: snap(point.y) };
}

function snapUp(value: number): number {
  return Math.ceil(value / GRID) * GRID || 0;
}

/** Labels longer than the terminal budget are cut with an ellipsis, in both sizing and drawing. */
export function displayLabel(label: string): string {
  return label.length > LABEL_MAX_CHARS
    ? `${label.slice(0, LABEL_MAX_CHARS - 1)}…`
    : label;
}

/**
 * Text cannot be measured during server rendering, so terminal and chip widths
 * come from a per-character estimate that errs wide for Geist at 12-13px.
 */
function estimateText(text: string, charWidth: number): number {
  return Math.ceil(text.length * charWidth);
}

export function terminalWidth(label: string): number {
  const text = estimateText(displayLabel(label), LABEL_CHAR_WIDTH);
  // lead, inset, lamp, gap, label, gap, digit, inset, tip
  const raw = LEAD + 10 + 8 + 8 + text + 10 + 8 + 8 + TERMINAL_TIP;
  return Math.max(9 * GRID, snapUp(raw));
}

function longest(names: readonly string[]): number {
  return names.reduce((max, name) => Math.max(max, name.length), 0);
}

function chipRows(nIn: number, nOut: number): number {
  return Math.max(nIn, nOut, 1);
}

/** Vertical offset of pin `index` in a column of `count` pins, centred against `rows`. */
function columnY(index: number, count: number, rows: number): number {
  return PIN_PITCH * (index + 1) + (rows - count) * GRID;
}

export function nodeGeometry(node: CircuitNode): NodeGeometry {
  const { inputs, outputs } = pinsOf(node);
  const pins: Record<PinName, Point> = {};

  switch (node.kind) {
    case "INPUT": {
      const width = terminalWidth(node.label);
      for (const pin of outputs) pins[pin] = { x: width, y: BODY_HEIGHT / 2 };
      return { width, height: BODY_HEIGHT, pins };
    }
    case "OUTPUT": {
      const width = terminalWidth(node.label);
      for (const pin of inputs) pins[pin] = { x: 0, y: BODY_HEIGHT / 2 };
      return { width, height: BODY_HEIGHT, pins };
    }
    case "NAND": {
      inputs.forEach((pin, i) => {
        pins[pin] = { x: 0, y: GRID + i * PIN_PITCH };
      });
      for (const pin of outputs)
        pins[pin] = { x: NAND_WIDTH, y: BODY_HEIGHT / 2 };
      return { width: NAND_WIDTH, height: BODY_HEIGHT, pins };
    }
    case "MODULE": {
      const { module } = node;
      const rows = chipRows(inputs.length, outputs.length);
      const nameChars =
        longest(module.inputNames) + longest(module.outputNames);
      const body = Math.max(
        8 * GRID,
        estimateText(displayLabel(module.label), CHIP_LABEL_CHAR_WIDTH) +
          2 * GRID,
        Math.ceil(nameChars * PIN_NAME_CHAR_WIDTH) + 4 * GRID,
      );
      const width = snapUp(body + 2 * CHIP_LEG);
      inputs.forEach((pin, i) => {
        pins[pin] = { x: 0, y: columnY(i, inputs.length, rows) };
      });
      outputs.forEach((pin, i) => {
        pins[pin] = { x: width, y: columnY(i, outputs.length, rows) };
      });
      return { width, height: (rows + 1) * PIN_PITCH, pins };
    }
  }
}

export function pinPosition(
  node: CircuitNode,
  pin: PinName,
  origin: Point = node.position,
): Point | undefined {
  const offset = nodeGeometry(node).pins[pin];
  return offset
    ? { x: origin.x + offset.x, y: origin.y + offset.y }
    : undefined;
}

/** The drawn body: what a focus or selection ring surrounds. */
export function nodeRect(
  node: CircuitNode,
  origin: Point = node.position,
): Rect {
  const { width, height } = nodeGeometry(node);
  return { x: origin.x, y: origin.y, width, height };
}

/** Body plus caption: the area other parts and detouring wires keep clear of. */
export function nodeFootprint(
  node: CircuitNode,
  origin: Point = node.position,
): Rect {
  const rect = nodeRect(node, origin);
  return node.kind === "NAND"
    ? { ...rect, height: rect.height + NAND_CAPTION_SPACE }
    : rect;
}

export function inflate(rect: Rect, by: number): Rect {
  return {
    x: rect.x - by,
    y: rect.y - by,
    width: rect.width + 2 * by,
    height: rect.height + 2 * by,
  };
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

function rightEdge(rect: Rect): number {
  return rect.x + rect.width;
}

function union(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

export function circuitBounds(nodes: readonly CircuitNode[]): Rect | null {
  let bounds: Rect | null = null;
  for (const node of nodes) {
    const footprint = nodeFootprint(node);
    bounds = bounds ? union(bounds, footprint) : footprint;
  }
  return bounds;
}

/**
 * The room a new part needs beyond its footprint: value tags and incoming wire
 * stubs on the input side, a lead on the output side, a tag row above.
 */
function clearance(footprint: Rect): Rect {
  return {
    x: footprint.x - 2 * GRID,
    y: footprint.y - GRID,
    width: footprint.width + 3 * GRID,
    height: footprint.height + 2 * GRID,
  };
}

/**
 * Where a new part goes without dragging: the first grid slot, row by row and
 * left to right, in the band between the input and output terminals that keeps
 * a clear gap around every existing part and off the `avoid` boxes (existing
 * wires). Row-major order puts a second gate to the right of the first, which
 * is the direction signals flow.
 */
export function nextFreeSlot(
  circuit: Circuit,
  node: CircuitNode,
  avoid: readonly Rect[] = [],
): Point {
  const others = circuit.nodes.filter((other) => other.id !== node.id);
  const bounds = circuitBounds(others);
  if (!bounds) return { x: 0, y: 0 };

  const blocked = others.map((other) => inflate(nodeFootprint(other), GRID));
  const probe = nodeFootprint(node, { x: 0, y: 0 });
  const columnStep = snapUp(probe.width + PLACEMENT_GAP);
  const rowStep = snapUp(probe.height + 2 * GRID);

  const inputs = others.filter((other) => other.kind === "INPUT");
  const outputs = others.filter((other) => other.kind === "OUTPUT");
  const left =
    inputs.length > 0
      ? snapUp(
          Math.max(...inputs.map((n) => rightEdge(nodeFootprint(n)))) +
            PLACEMENT_GAP,
        )
      : snap(bounds.x);
  const right =
    outputs.length > 0
      ? Math.min(...outputs.map((n) => nodeFootprint(n).x)) - PLACEMENT_GAP
      : left + 4 * columnStep;
  const columns = Math.max(
    1,
    Math.floor((right - left - probe.width) / columnStep) + 1,
  );
  const top = snap(bounds.y);

  for (let row = 0; row < MAX_PLACEMENT_ROWS; row++) {
    for (let column = 0; column < columns; column++) {
      const candidate = {
        x: left + column * columnStep,
        y: top + row * rowStep,
      };
      const footprint = nodeFootprint(node, candidate);
      const room = clearance(footprint);
      if (
        !blocked.some((rect) => rectsIntersect(rect, footprint)) &&
        !avoid.some((rect) => rectsIntersect(rect, room))
      ) {
        return candidate;
      }
    }
  }
  return { x: left, y: top + MAX_PLACEMENT_ROWS * rowStep };
}

/**
 * Screen pixels per world unit that a fitted board never exceeds, so a small
 * circuit on a wide screen is not blown up next to 15px body text.
 */
export const FIT_MAX_SCALE = 1.25;
/** Below this scale the 12-unit part labels drop under 9px on screen. */
export const FIT_LEGIBLE_SCALE = 0.75;

function frameBounds(bounds: Rect | null): Rect {
  if (!bounds) {
    return {
      x: -MIN_FIT.width / 2,
      y: -MIN_FIT.height / 2,
      ...MIN_FIT,
    };
  }
  const width = Math.max(bounds.width + 2 * FIT_PADDING, MIN_FIT.width);
  const height = Math.max(bounds.height + 2 * FIT_PADDING, MIN_FIT.height);
  return {
    x: bounds.x + bounds.width / 2 - width / 2,
    y: bounds.y + bounds.height / 2 - height / 2,
    width,
    height,
  };
}

/**
 * The view box that frames every part with a margin, never closer than a
 * minimum size. Given the board's size in pixels, the view takes the board's
 * aspect ratio and a scale between `minScale` and FIT_MAX_SCALE. Content that
 * fits is centred; content too large for `minScale` keeps its top-left corner,
 * where the inputs are, in view.
 */
export function fitViewBox(
  bounds: Rect | null,
  viewport?: Size | null,
  minScale = 0,
): Rect {
  const framed = frameBounds(bounds);
  if (!viewport || viewport.width <= 0 || viewport.height <= 0) return framed;
  const fitsWidth = viewport.width / framed.width;
  const fitsHeight = viewport.height / framed.height;
  const scale = Math.min(
    FIT_MAX_SCALE,
    Math.max(minScale, Math.min(fitsWidth, fitsHeight)),
  );
  const width = viewport.width / scale;
  const height = viewport.height / scale;
  const corner = bounds ?? framed;
  return {
    x:
      scale > fitsWidth
        ? corner.x - GRID
        : framed.x + (framed.width - width) / 2,
    y:
      scale > fitsHeight
        ? corner.y - GRID
        : framed.y + (framed.height - height) / 2,
    width,
    height,
  };
}

function center(rect: Rect): Point {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

/**
 * Zooms by `factor` (>1 magnifies) keeping `anchor` at the same place on screen.
 * The width is clamped, so the applied factor can be smaller than requested.
 */
export function zoomViewBox(view: Rect, factor: number, anchor?: Point): Rect {
  const fixed = anchor ?? center(view);
  const width = Math.min(
    MAX_VIEW_WIDTH,
    Math.max(MIN_VIEW_WIDTH, view.width / factor),
  );
  const applied = view.width / width;
  return {
    x: fixed.x - (fixed.x - view.x) / applied,
    y: fixed.y - (fixed.y - view.y) / applied,
    width,
    height: view.height / applied,
  };
}

export function panViewBox(view: Rect, dx: number, dy: number): Rect {
  return { ...view, x: view.x + dx, y: view.y + dy };
}

export type OffViewSide = "left" | "right" | "above" | "below";

/** Which way a part lies when none of its footprint is in `view`; null when any of it shows. */
export function offViewSide(footprint: Rect, view: Rect): OffViewSide | null {
  if (rectsIntersect(footprint, view)) return null;
  if (footprint.x >= rightEdge(view)) return "right";
  if (rightEdge(footprint) <= view.x) return "left";
  return footprint.y >= view.y + view.height ? "below" : "above";
}

const SIDE_WORDS: Record<OffViewSide, string> = {
  left: "off to the left",
  right: "off to the right",
  above: "above the view",
  below: "below the view",
};

/** "Gate is off to the right.", "Sensor A and Sensor B are above the view." */
export function offViewSentence(
  parts: readonly { label: string; side: OffViewSide }[],
): string {
  const sides = [...new Set(parts.map((part) => part.side))];
  const clauses = sides.map((side) => {
    const labels = parts
      .filter((part) => part.side === side)
      .map((part) => part.label);
    const names =
      labels.length === 1
        ? (labels[0] ?? "")
        : `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
    return `${names} ${labels.length === 1 ? "is" : "are"} ${SIDE_WORDS[side]}`;
  });
  return `${clauses.join(", and ")}.`;
}
