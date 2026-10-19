/**
 * Seeded random NAND-only circuits for differential testing. A spec is a
 * topologically ordered gate list; the circuit built from it shuffles node and
 * wire order and permutes ids, so correctness cannot hinge on listing order or id format.
 */
import type { Rng } from "./prng";
import type { Circuit, CircuitNode, PinRef, Wire } from "./subjects";

export type Source =
  | { kind: "input"; index: number }
  | { kind: "gate"; index: number };

export interface NandDagSpec {
  nIn: number;
  nOut: number;
  /** Gate g reads only inputs and gates before g, so the graph is acyclic by construction. */
  gates: { a: Source; b: Source }[];
  /** Driver of each output, by output index. */
  outputs: Source[];
}

const MAX_GATES = 24;
const inputSource = (index: number): Source => ({ kind: "input", index });
const gateSource = (index: number): Source => ({ kind: "gate", index });

function pickSource(rng: Rng, nIn: number, gatesBefore: number): Source {
  if (gatesBefore > 0 && rng.chance(0.65)) {
    // Leaning on recent gates makes cones deep instead of only wide.
    const low = rng.chance(0.5) ? Math.max(0, gatesBefore - 4) : 0;
    return gateSource(rng.int(low, gatesBefore - 1));
  }
  return inputSource(rng.int(0, nIn - 1));
}

type GateSpec = NandDagSpec["gates"][number];

/** Gates that each read inputs or any earlier gate. */
function randomChain(rng: Rng, nIn: number, count: number): GateSpec[] {
  return Array.from({ length: count }, (_, g) => ({
    a: pickSource(rng, nIn, g),
    b: pickSource(rng, nIn, g),
  }));
}

/** Gates appended after `before` others that read inputs and those gates, never each other. */
function randomSiblings(
  rng: Rng,
  nIn: number,
  count: number,
  before: number,
): GateSpec[] {
  return Array.from({ length: count }, () => ({
    a: pickSource(rng, nIn, before),
    b: pickSource(rng, nIn, before),
  }));
}

/** Outputs on dedicated last gates that nothing reads: the compiler must not buffer these. */
function withDedicatedTails(rng: Rng, nIn: number, nOut: number): NandDagSpec {
  const body = randomChain(rng, nIn, rng.int(0, MAX_GATES - nOut));
  const tails = randomSiblings(rng, nIn, nOut, body.length);
  return {
    nIn,
    nOut,
    gates: [...body, ...tails],
    outputs: tails.map((_, k) => gateSource(body.length + k)),
  };
}

/** Gates that the gate driving `source` reads directly. */
function gateInputsOf(gates: NandDagSpec["gates"], source: Source): Source[] {
  const gate = source.kind === "gate" ? gates[source.index] : undefined;
  return gate ? [gate.a, gate.b].filter((input) => input.kind === "gate") : [];
}

/** Free wiring: outputs may come straight from inputs, share a driver, or tap a gate another output reads. */
function withFreeOutputs(rng: Rng, nIn: number, nOut: number): NandDagSpec {
  const gates = randomChain(rng, nIn, rng.int(1, MAX_GATES));
  const outputs: Source[] = [];
  for (let k = 0; k < nOut; k++) {
    const roll = rng.next();
    const tappable = outputs.flatMap((source) => gateInputsOf(gates, source));
    if (roll < 0.15) {
      outputs.push(inputSource(rng.int(0, nIn - 1)));
    } else if (roll < 0.25 && outputs.length > 0) {
      outputs.push(rng.pick(outputs));
    } else if (roll < 0.85 && tappable.length > 0) {
      outputs.push(rng.pick(tappable));
    } else if (rng.chance(0.5)) {
      outputs.push(
        gateSource(
          gates.length - 1 - rng.int(0, Math.min(2, gates.length - 1)),
        ),
      );
    } else {
      outputs.push(gateSource(rng.int(0, gates.length - 1)));
    }
  }
  // Tapped gates were chosen after their readers; shuffling also puts them before.
  return { nIn, nOut, gates, outputs: rng.shuffle(outputs) };
}

export function generateNandDag(rng: Rng): NandDagSpec {
  const nIn = rng.int(2, 4);
  const nOut = rng.int(1, 3);
  return rng.chance(0.3)
    ? withDedicatedTails(rng, nIn, nOut)
    : withFreeOutputs(rng, nIn, nOut);
}

function permutedIds(rng: Rng, prefix: string, count: number): string[] {
  return rng.shuffle(
    Array.from({ length: count }, (_, i) => `${prefix}-${i + 1}`),
  );
}

function idAt(ids: readonly string[], index: number): string {
  const id = ids[index];
  if (id === undefined) throw new RangeError(`no id at ${index}`);
  return id;
}

export function nandDagToCircuit(
  spec: NandDagSpec,
  rng: Rng,
  name: string,
): Circuit {
  const inputIds = permutedIds(rng, "sensor", spec.nIn);
  const gateIds = permutedIds(rng, "gate", spec.gates.length);
  const outputIds = permutedIds(rng, "lamp", spec.nOut);
  const pinOf = (source: Source): PinRef => ({
    node: idAt(source.kind === "input" ? inputIds : gateIds, source.index),
    pin: "out",
  });

  const nodes: CircuitNode[] = [
    ...inputIds.map(
      (id, index): CircuitNode => ({
        id,
        kind: "INPUT",
        name: String.fromCharCode(65 + index),
        label: `Sensor ${String.fromCharCode(65 + index)}`,
        index,
        position: { x: 0, y: 80 * index },
      }),
    ),
    ...gateIds.map(
      (id, g): CircuitNode => ({
        id,
        kind: "NAND",
        position: { x: 120 + 40 * g, y: 24 * g },
      }),
    ),
    ...outputIds.map(
      (id, index): CircuitNode => ({
        id,
        kind: "OUTPUT",
        name: `Y${index}`,
        label: `Lamp ${index}`,
        index,
        position: { x: 1200, y: 80 * index },
      }),
    ),
  ];

  const connections: Omit<Wire, "id">[] = [];
  spec.gates.forEach((gate, g) => {
    const [first, second] = rng.chance(0.5) ? ["a", "b"] : ["b", "a"];
    connections.push({
      from: pinOf(gate.a),
      to: { node: idAt(gateIds, g), pin: first },
    });
    connections.push({
      from: pinOf(gate.b),
      to: { node: idAt(gateIds, g), pin: second },
    });
  });
  spec.outputs.forEach((source, k) => {
    connections.push({
      from: pinOf(source),
      to: { node: idAt(outputIds, k), pin: "in" },
    });
  });

  return {
    schemaVersion: 1,
    id: name,
    name,
    nodes: rng.shuffle(nodes),
    wires: rng
      .shuffle(connections)
      .map((connection, k) => ({ id: `wire-${k + 1}`, ...connection })),
  };
}

/** One line a failing case can be rebuilt from by hand. */
export function describeNandDag(spec: NandDagSpec): string {
  const name = (source: Source): string =>
    `${source.kind === "input" ? "i" : "g"}${source.index}`;
  const gates = spec.gates
    .map((gate, g) => `g${g}=NAND(${name(gate.a)},${name(gate.b)})`)
    .join(" ");
  const outputs = spec.outputs
    .map((source, k) => `y${k}=${name(source)}`)
    .join(" ");
  return `nIn=${spec.nIn} nOut=${spec.nOut} | ${gates} | ${outputs}`;
}
