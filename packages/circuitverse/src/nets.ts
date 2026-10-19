import { NODE_TYPE } from "./elements";

/**
 * The scope's wiring as CircuitVerse resolves it: a net is a connected component of the
 * undirected connection graph, because Node.resolve() pushes a value to every connected
 * node whatever its type, so a wire may pass through one input pin to reach another.
 */
export interface Nets {
  /** Representative node of the net containing `node`. */
  find(node: number): number;
  /** Number of nets among the kept nodes. */
  readonly count: number;
  /** Pin nodes no element claimed, dropped the way CircuitVerse's removeBugNodes drops them on load. */
  readonly dropped: readonly number[];
}

export type NetSource =
  | { kind: "driven"; driver: string }
  | { kind: "floating" }
  | { kind: "contention"; drivers: readonly string[] };

/**
 * Keeps wire nodes (type 2) and claimed pins, then joins every connection between kept
 * nodes. `connections` must already hold valid indexes into the node list.
 */
export function buildNets(
  types: readonly number[],
  connections: readonly (readonly number[])[],
  claimed: ReadonlySet<number>,
): Nets {
  const kept = types.map(
    (type, node) => type === NODE_TYPE.intermediate || claimed.has(node),
  );
  const parent = types.map((_, node) => node);
  const parentOf = (node: number): number => parent[node] ?? node;
  const find = (node: number): number => {
    let current = node;
    while (parentOf(current) !== current) {
      parent[current] = parentOf(parentOf(current));
      current = parentOf(current);
    }
    return current;
  };
  const union = (a: number, b: number): void => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA === rootB) return;
    parent[Math.max(rootA, rootB)] = Math.min(rootA, rootB);
  };

  for (const [node, links] of connections.entries()) {
    if (!kept[node]) continue;
    for (const other of links) {
      if (kept[other]) union(node, other);
    }
  }

  const roots = new Set<number>();
  const dropped: number[] = [];
  for (const [node, keep] of kept.entries()) {
    if (keep) roots.add(find(node));
    else dropped.push(node);
  }
  return { find, count: roots.size, dropped };
}

/**
 * Resolves "this pin is driven by that element": the drivers of a net are the claimed
 * type-1 pins in it. None is a floating input, which CircuitVerse leaves undefined; two
 * or more is contention.
 */
export function netSources(
  nets: Nets,
  drivers: readonly { sid: string; node: number }[],
): (node: number) => NetSource {
  const byNet = new Map<number, string[]>();
  for (const { sid, node } of drivers) {
    const root = nets.find(node);
    const list = byNet.get(root);
    if (list === undefined) byNet.set(root, [sid]);
    else list.push(sid);
  }
  return (node) => {
    const found = byNet.get(nets.find(node)) ?? [];
    const [only] = found;
    if (only === undefined) return { kind: "floating" };
    return found.length === 1
      ? { kind: "driven", driver: only }
      : { kind: "contention", drivers: found };
  };
}
