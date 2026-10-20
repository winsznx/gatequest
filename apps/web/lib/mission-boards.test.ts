import { MISSIONS } from "@gatequest/content";
import type { Circuit } from "@gatequest/logic";
import { describe, expect, it } from "vitest";
import {
  circuitBounds,
  FIT_LEGIBLE_SCALE,
  fitViewBox,
  nodeFootprint,
  type Rect,
  type Size,
} from "./editor-geometry";

/** A classic scrollbar, the narrowest the page can get at a given window width. */
const SCROLLBAR = 15;
const PAGE_MAX = 1440;
const PAGE_PADDING = 24;
const GAP = 16;
const INSPECTOR_MIN = 240;
/** The board's 1px border on each side. */
const BORDER = 2;
/** The editor toolbar above the drawing area: 32px buttons, 6px padding, a 1px rule. */
const TOOLBAR = 45;

/**
 * The drawing area of the wiring board in the workshop's three-column layout, as
 * workshop-layout.tsx sizes it: columns 7fr, 9fr and minmax(15rem, 4fr) inside the page's
 * padding. Its height follows BOARD_CLASS: clamp(28rem, 100dvh - 15rem, 46rem) less the
 * toolbar.
 */
function board(window: { width: number; height: number }): Size {
  const content =
    Math.min(window.width - SCROLLBAR, PAGE_MAX) - 2 * PAGE_PADDING;
  const columns = content - 2 * GAP;
  const inspector = Math.max(INSPECTOR_MIN, (columns * 4) / 20);
  const width = Math.floor(((columns - inspector) * 9) / 16) - BORDER;
  const editor = Math.min(Math.max(448, window.height - 240), 736);
  return { width, height: editor - TOOLBAR - BORDER };
}

function inside(part: Rect, view: Rect): boolean {
  return (
    part.x >= view.x &&
    part.y >= view.y &&
    part.x + part.width <= view.x + view.width &&
    part.y + part.height <= view.y + view.height
  );
}

/** Labels of the parts the first, legible view leaves out of sight. */
function offView(circuit: Circuit, size: Size): string[] {
  const view = fitViewBox(
    circuitBounds(circuit.nodes),
    size,
    FIT_LEGIBLE_SCALE,
  );
  return circuit.nodes
    .filter((node) => !inside(nodeFootprint(node), view))
    .map((node) => node.id);
}

const WINDOWS = [
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
];

describe.each(
  MISSIONS.map((mission) => [mission.id, mission] as const),
)("the %s board", (_, mission) => {
  it.each(
    WINDOWS,
  )("opens with every terminal in view at a legible scale in a $width x $height window", (window) => {
    expect(offView(mission.starter, board(window))).toEqual([]);
  });

  it.each(
    WINDOWS,
  )("shows the whole worked solution at a legible scale in a $width x $height window", (window) => {
    expect(offView(mission.solution, board(window))).toEqual([]);
  });
});
