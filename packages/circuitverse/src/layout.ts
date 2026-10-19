import type { Point } from "@gatequest/logic";
import type { NandRecord } from "./lower";
import { compareCodeUnits } from "./text";

/** The workshop editor snaps parts to a 12px grid. */
const GRID = 12;
/** CircuitVerse draws on a 10-unit grid and a gate spans about 40 units; every 5 units become one 12px cell. */
const UNITS_PER_CELL = 5;
/** A NAND symbol is 72px wide and 48px tall, with a 24px caption under it. */
const NAND_WIDTH = 6 * GRID;
const NAND_HEIGHT = 6 * GRID;
/** Room between NANDs inside one gate's cluster for wires and value tags. */
const COLUMN_STEP = 10 * GRID;
const ROW_STEP = 8 * GRID;
const TERMINAL_HEIGHT = 4 * GRID;
const MIN_TERMINAL_WIDTH = 9 * GRID;
const CLEARANCE = 2 * GRID;
/** Wider empty bands between parts are collapsed to these, so a cone cut from a big scope stays compact. */
const MAX_GAP_X = 8 * GRID;
const MAX_GAP_Y = 4 * GRID;
const FIRST_INPUT_SIGNAL = 2;

export interface LayoutTerminal {
  label: string;
  /** CircuitVerse coordinates of the Input or Output element. */
  x: number;
  y: number;
}

export interface LayoutOwner {
  x: number;
  y: number;
  /** Output owners only hold the two-NAND buffer of an output wired straight to an input. */
  kind: "gate" | "output";
  /** For output owners, the position of that output in the selection. */
  outputIndex?: number;
}

export interface Layout {
  inputs: Point[];
  outputs: Point[];
  nands: Point[];
}

interface Block {
  key: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Cluster {
  owner: string;
  /** Position of each record (by index) relative to the cluster's top-left corner. */
  offsets: Map<number, Point>;
  width: number;
  height: number;
}

/**
 * Places the imported circuit from CircuitVerse coordinates: each Input, Output and gate
 * keeps its CircuitVerse position scaled to the 12px grid, a gate's NANDs sit together
 * around that position (columns follow signal flow inside the gate), and parts that
 * collide are moved down. Every step is integer arithmetic over sorted keys, so the same
 * file and selection always give the same positions.
 */
export function layoutCircuit(spec: {
  inputs: readonly LayoutTerminal[];
  outputs: readonly LayoutTerminal[];
  records: readonly NandRecord[];
  owners: ReadonlyMap<string, LayoutOwner>;
}): Layout {
  const firstGate = FIRST_INPUT_SIGNAL + spec.inputs.length;
  const terminal = (key: string, item: LayoutTerminal): Block => {
    const width = terminalWidth(item.label);
    const anchor = scaled(item);
    return {
      key,
      width,
      height: TERMINAL_HEIGHT,
      x: snap(anchor.x - width / 2),
      y: snap(anchor.y - TERMINAL_HEIGHT / 2),
    };
  };
  const inputBlocks = spec.inputs.map((item, k) => terminal(`in:${k}`, item));
  const outputBlocks = spec.outputs.map((item, k) =>
    terminal(`out:${k}`, item),
  );

  const clusters = clustersOf(spec.records, firstGate);
  const clusterBlocks = clusters.map((cluster): Block => {
    const owner = spec.owners.get(cluster.owner) ?? {
      x: 0,
      y: 0,
      kind: "gate",
    };
    const anchor = scaled(owner);
    const output =
      owner.kind === "output" && owner.outputIndex !== undefined
        ? outputBlocks[owner.outputIndex]
        : undefined;
    const x =
      output === undefined
        ? snap(anchor.x - cluster.width / 2)
        : output.x - 2 * CLEARANCE - cluster.width;
    return {
      key: `gate:${cluster.owner}`,
      x,
      y: snap(anchor.y - cluster.height / 2),
      width: cluster.width,
      height: cluster.height,
    };
  });

  const blocks = place([...inputBlocks, ...outputBlocks, ...clusterBlocks]);
  collapse(blocks, "x", "width", MAX_GAP_X);
  collapse(blocks, "y", "height", MAX_GAP_Y);
  const left = smallest(blocks.map((block) => block.x));
  const top = smallest(blocks.map((block) => block.y));
  const at = (key: string): Point => {
    const block = blocks.find((candidate) => candidate.key === key);
    return block === undefined
      ? { x: 0, y: 0 }
      : { x: normalizeZero(block.x - left), y: normalizeZero(block.y - top) };
  };

  const nands: Point[] = spec.records.map(() => ({ x: 0, y: 0 }));
  for (const cluster of clusters) {
    const origin = at(`gate:${cluster.owner}`);
    for (const [record, offset] of cluster.offsets) {
      nands[record] = { x: origin.x + offset.x, y: origin.y + offset.y };
    }
  }
  return {
    inputs: spec.inputs.map((_, k) => at(`in:${k}`)),
    outputs: spec.outputs.map((_, k) => at(`out:${k}`)),
    nands,
  };
}

/**
 * The editor sizes a terminal from its label at about 6.8px per character (labels longer
 * than 20 characters are cut), never under 108px. The layout reserves the same width so
 * imported parts don't overlap.
 */
function terminalWidth(label: string): number {
  const text = Math.ceil(Math.min(label.length, 20) * 6.8);
  return Math.max(MIN_TERMINAL_WIDTH, snapUp(76 + text));
}

/** Groups records by owner in order of first appearance and lays each group out by depth inside it. */
function clustersOf(
  records: readonly NandRecord[],
  firstGate: number,
): Cluster[] {
  const byOwner = new Map<string, number[]>();
  for (const [index, record] of records.entries()) {
    byOwner.set(record.owner, [...(byOwner.get(record.owner) ?? []), index]);
  }
  return [...byOwner].map(([owner, members]) => {
    const depth = new Map<number, number>();
    for (const index of members) {
      const record = records[index];
      if (record === undefined) continue;
      const inside = [record.a, record.b]
        .map((operand) => operand - firstGate)
        .filter((operandIndex) => depth.has(operandIndex));
      const deepest = Math.max(
        -1,
        ...inside.map((operandIndex) => depth.get(operandIndex) ?? 0),
      );
      depth.set(index, deepest + 1);
    }
    const columns: number[][] = [];
    for (const index of members) {
      const column = depth.get(index) ?? 0;
      columns[column] = [...(columns[column] ?? []), index];
    }
    const rows = Math.max(...columns.map((column) => column.length));
    const offsets = new Map<number, Point>();
    for (const [column, indexes] of columns.entries()) {
      const centring = ((rows - indexes.length) * ROW_STEP) / 2;
      for (const [row, index] of indexes.entries()) {
        offsets.set(index, {
          x: column * COLUMN_STEP,
          y: centring + row * ROW_STEP,
        });
      }
    }
    return {
      owner,
      offsets,
      width: (columns.length - 1) * COLUMN_STEP + NAND_WIDTH,
      height: (rows - 1) * ROW_STEP + NAND_HEIGHT,
    };
  });
}

/** Top to bottom, then left to right; a block that collides with a placed one moves below it. */
function place(blocks: readonly Block[]): Block[] {
  const ordered = blocks.toSorted(
    (a, b) => a.y - b.y || a.x - b.x || compareCodeUnits(a.key, b.key),
  );
  const placed: Block[] = [];
  for (const block of ordered) {
    const candidate = { ...block };
    for (
      let hits = collisions(candidate, placed);
      hits.length > 0;
      hits = collisions(candidate, placed)
    ) {
      candidate.y = Math.max(
        ...hits.map((hit) => hit.y + hit.height + CLEARANCE),
      );
    }
    placed.push(candidate);
  }
  return placed;
}

function collisions(block: Block, placed: readonly Block[]): Block[] {
  return placed.filter(
    (other) =>
      block.x < other.x + other.width + CLEARANCE &&
      other.x < block.x + block.width + CLEARANCE &&
      block.y < other.y + other.height + CLEARANCE &&
      other.y < block.y + block.height + CLEARANCE,
  );
}

/**
 * Collapses empty bands along one axis down to `maxGap`. A band no block overlaps can be
 * removed by shifting everything past it by the same amount, so no overlap appears.
 */
function collapse(
  blocks: Block[],
  axis: "x" | "y",
  size: "width" | "height",
  maxGap: number,
): void {
  const ordered = blocks.toSorted(
    (a, b) => a[axis] - b[axis] || compareCodeUnits(a.key, b.key),
  );
  const [first] = ordered;
  if (first === undefined) return;
  let reach = first[axis] + first[size];
  let shift = 0;
  for (const block of ordered.slice(1)) {
    const start = block[axis] - shift;
    if (start > reach + maxGap) shift += start - (reach + maxGap);
    block[axis] -= shift;
    reach = Math.max(reach, block[axis] + block[size]);
  }
}

function scaled(point: { x: number; y: number }): Point {
  return {
    x: normalizeZero(Math.round(point.x / UNITS_PER_CELL) * GRID),
    y: normalizeZero(Math.round(point.y / UNITS_PER_CELL) * GRID),
  };
}

function smallest(values: readonly number[]): number {
  return values.reduce((min, value) => Math.min(min, value), values[0] ?? 0);
}

function snap(value: number): number {
  return normalizeZero(Math.round(value / GRID) * GRID);
}

function snapUp(value: number): number {
  return normalizeZero(Math.ceil(value / GRID) * GRID);
}

/** Math.round(-0.4) is -0; positions should never carry a negative zero into saved drafts. */
function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}
