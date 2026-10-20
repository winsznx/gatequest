import type { Nets } from "./nets";

/**
 * Where CircuitVerse's editor would wire two nets together that the file keeps apart. On the
 * first update after loading, every node runs Node.nodeConnect() (node.js): a node at exactly
 * the position of another node is connected to it, and otherwise a node strictly inside an
 * axis-aligned wire is spliced into that wire (wire.js checkConvergence). The saved
 * connections then no longer describe what the editor simulates. Embed mode skips this, so
 * the same file can behave two ways; the importer refuses such wiring rather than guess.
 */
export interface WiringContact {
  kind: "coincide" | "on-wire";
  /** CircuitVerse canvas coordinates of the contact. */
  x: number;
  y: number;
  /** The node that touches something of another net. */
  node: number;
  /** "coincide": the other node at the same point. "on-wire": one end of the wire it sits on. */
  other: number;
}

export interface EditorMerges {
  /** A contact that would join `net` to another net in the editor, or undefined when there is none. */
  contactFor(net: number): WiringContact | undefined;
}

export interface Point {
  x: number;
  y: number;
}

interface Line {
  /** Alive nodes on the line, sorted by their position along it. */
  nodes: number[];
  /** Their position along the line, in the same order. */
  along: number[];
  /** nextLink[i] leads to the first k >= i whose pair (k, k + 1) is not joined yet. */
  nextLink: Int32Array;
}

/**
 * Finds every contact once and merges the nets it joins, so a selection can then ask about
 * its nets in constant time. `positions[node]` is the absolute position of a node that
 * survives loading and null for one that does not. Each pair of neighbours on a line is
 * joined at most once, so long wires over crowded lines stay linear.
 */
export function editorMerges(
  positions: readonly (Point | null)[],
  connections: readonly (readonly number[])[],
  nets: Nets,
): EditorMerges {
  const parent = new Map<number, number>();
  const witness = new Map<number, WiringContact>();
  const find = (net: number): number => {
    let root = net;
    for (let up = parent.get(root); up !== undefined; up = parent.get(root)) {
      root = up;
    }
    for (let current = net; current !== root; ) {
      const next = parent.get(current) ?? root;
      parent.set(current, root);
      current = next;
    }
    return root;
  };
  const merged = (node: number): number => find(nets.find(node));
  const join = (a: number, b: number, contact: () => WiringContact): void => {
    const rootA = merged(a);
    const rootB = merged(b);
    if (rootA === rootB) return;
    const [low, high] = rootA < rootB ? [rootA, rootB] : [rootB, rootA];
    parent.set(high, low);
    witness.set(low, witness.get(low) ?? witness.get(high) ?? contact());
  };
  const at = (node: number): Point => positions[node] ?? { x: 0, y: 0 };

  const byPoint = new Map<string, number[]>();
  for (const [node, point] of positions.entries()) {
    if (point === null) continue;
    const key = `${point.x},${point.y}`;
    const list = byPoint.get(key);
    if (list === undefined) byPoint.set(key, [node]);
    else list.push(node);
  }
  for (const members of byPoint.values()) {
    for (const [i, node] of members.entries()) {
      const other = members[i - 1];
      if (other === undefined) continue;
      join(node, other, () => ({ kind: "coincide", ...at(node), node, other }));
    }
  }

  const rows = linesOf(
    positions,
    (point) => point.y,
    (point) => point.x,
  );
  const columns = linesOf(
    positions,
    (point) => point.x,
    (point) => point.y,
  );

  /** Joins the wire's net with every node strictly between its ends on the line. */
  const splice = (
    line: Line | undefined,
    from: number,
    to: number,
    end: number,
  ): void => {
    if (line === undefined) return;
    const first = upperBound(line.along, Math.min(from, to));
    const last = lowerBound(line.along, Math.max(from, to)) - 1;
    if (first > last) return;
    const onWire = (node: number) => (): WiringContact => ({
      kind: "on-wire",
      ...at(node),
      node,
      other: end,
    });
    const head = line.nodes[first] ?? end;
    join(end, head, onWire(head));
    for (
      let k = nextUnlinked(line, first);
      k < last;
      k = nextUnlinked(line, k)
    ) {
      const a = line.nodes[k] ?? end;
      const b = line.nodes[k + 1] ?? end;
      join(a, b, onWire(merged(a) === merged(end) ? b : a));
      line.nextLink[k] = k + 1;
    }
  };

  for (const [node, links] of connections.entries()) {
    const start = positions[node];
    if (start === null || start === undefined) continue;
    for (const other of links) {
      const end = positions[other];
      if (other <= node || end === null || end === undefined) continue;
      if (start.y === end.y && start.x !== end.x) {
        splice(rows.get(start.y), start.x, end.x, node);
      } else if (start.x === end.x && start.y !== end.y) {
        splice(columns.get(start.x), start.y, end.y, node);
      }
    }
  }

  return { contactFor: (net) => witness.get(merged(net)) };
}

function linesOf(
  positions: readonly (Point | null)[],
  key: (point: Point) => number,
  along: (point: Point) => number,
): Map<number, Line> {
  const grouped = new Map<number, number[]>();
  for (const [node, point] of positions.entries()) {
    if (point === null) continue;
    const list = grouped.get(key(point));
    if (list === undefined) grouped.set(key(point), [node]);
    else list.push(node);
  }
  const position = (node: number): number =>
    along(positions[node] ?? { x: 0, y: 0 });
  const lines = new Map<number, Line>();
  for (const [line, members] of grouped) {
    const nodes = members.toSorted(
      (a, b) => position(a) - position(b) || a - b,
    );
    lines.set(line, {
      nodes,
      along: nodes.map(position),
      nextLink: Int32Array.from(nodes.keys()),
    });
  }
  return lines;
}

/** Index of the first value at least `value` in an ascending list. */
function lowerBound(values: readonly number[], value: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((values[middle] ?? value) < value) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Index of the first value greater than `value` in an ascending list. */
function upperBound(values: readonly number[], value: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((values[middle] ?? value) <= value) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The first pair at or after `index` not yet joined, compressing the path on the way. */
function nextUnlinked(line: Line, index: number): number {
  let root = index;
  for (let next = line.nextLink[root]; next !== undefined && next !== root; ) {
    root = next;
    next = line.nextLink[root];
  }
  for (let current = index; current !== root; ) {
    const next = line.nextLink[current] ?? root;
    line.nextLink[current] = root;
    current = next;
  }
  return root;
}
