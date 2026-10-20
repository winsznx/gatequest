import { NODE_TYPE } from "./elements";

/**
 * The scope's wiring as CircuitVerse resolves it: a net is a connected component of the
 * undirected connection graph, because Node.resolve() pushes a value to every connected
 * node whatever its type, so a wire may pass through one input pin to reach another.
 */
export interface Nets {
  /** Representative node of the net containing `node`. */
  find(node: number): number;
  /** Number of nets among the nodes that survive loading. */
  readonly count: number;
  /** Whether the node is still there once CircuitVerse's loader has cleaned up. */
  survives(node: number): boolean;
  /** Pin nodes no element claimed that the loader deletes. */
  readonly dropped: readonly number[];
  /** Pin nodes no element claimed that the loader keeps anyway (see survivingNodes). */
  readonly strays: readonly number[];
}

export type NetSource =
  | { kind: "driven"; driver: string }
  | { kind: "floating" }
  | { kind: "contention"; drivers: readonly string[] };

/**
 * Which nodes are left after CircuitVerse's load-time removeBugNodes() (load.js), replayed
 * step for step:
 *
 * - It walks allNodes and deletes every pin (type 0 or 1) no element claimed. Node.delete()
 *   also deletes a wire node (type 2) left with no connections, and that cascades.
 * - After any deletion the loop sets i = 0 and then increments it, so the node that is
 *   first in allNodes at that moment is never looked at again. An unclaimed pin that
 *   reaches the front that way survives and keeps joining the wires it touches.
 *
 * Unclaimed pins are deleted in file order, apart from the front one, so the replay is one
 * pass in that order with a pointer to the front: linear in nodes plus connections.
 */
export function survivingNodes(
  types: readonly number[],
  connections: readonly (readonly number[])[],
  claimed: ReadonlySet<number>,
): boolean[] {
  const alive = types.map(() => true);
  const links = types.map(() => new Set<number>());
  for (const [node, list] of connections.entries()) {
    for (const other of list) {
      if (other === node) continue;
      links[node]?.add(other);
      links[other]?.add(node);
    }
  }
  const unclaimedPin = (node: number): boolean =>
    types[node] !== NODE_TYPE.intermediate && !claimed.has(node);

  const remove = (start: number): void => {
    const stack = [start];
    for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
      if (!alive[node]) continue;
      alive[node] = false;
      for (const other of links[node] ?? []) {
        const theirs = links[other];
        theirs?.delete(node);
        if (
          alive[other] &&
          theirs?.size === 0 &&
          types[other] === NODE_TYPE.intermediate
        ) {
          stack.push(other);
        }
      }
      links[node]?.clear();
    }
  };

  let front = 0;
  const frontNode = (): number => {
    while (front < types.length && !alive[front]) front += 1;
    return front;
  };
  // i = 0 runs once, before anything is deleted, so the first node is checked once.
  if (types.length > 0 && unclaimedPin(0)) remove(0);
  for (let node = 1; node < types.length; node += 1) {
    if (!alive[node] || !unclaimedPin(node)) continue;
    if (node === frontNode()) continue;
    remove(node);
  }
  return alive;
}

/**
 * Joins every connection between nodes that survive loading. `connections` must already
 * hold valid indexes into the node list.
 */
export function buildNets(
  types: readonly number[],
  connections: readonly (readonly number[])[],
  claimed: ReadonlySet<number>,
): Nets {
  const alive = survivingNodes(types, connections, claimed);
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
    if (!alive[node]) continue;
    for (const other of links) {
      if (alive[other]) union(node, other);
    }
  }

  const roots = new Set<number>();
  const dropped: number[] = [];
  const strays: number[] = [];
  for (const [node, kept] of alive.entries()) {
    const pin = types[node] !== NODE_TYPE.intermediate && !claimed.has(node);
    if (kept) roots.add(find(node));
    if (pin) (kept ? strays : dropped).push(node);
  }
  return {
    find,
    count: roots.size,
    survives: (node) => alive[node] === true,
    dropped,
    strays,
  };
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
