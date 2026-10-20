import {
  type MachineDefinition,
  resolveCuratedCircuit,
} from "@gatequest/content";
import type {
  Circuit,
  CircuitNode,
  Command,
  Evaluation,
  Signal,
  TruthTableRow,
} from "@gatequest/logic";
import { nodeLabel } from "@gatequest/logic";
import {
  type Bit,
  bitsToIndex,
  type ChainEvaluation,
  type CircuitRef,
  EvaluationError,
  type Hex,
  type Netlist,
  NetlistError,
  truthTable as netlistTruthTable,
} from "@gatequest/tapeout";
import { sameBits } from "./bits";
import type {
  ChainRead,
  ChainSource,
  ChainTarget,
  LocalSource,
  MachinePort,
  MachineState,
  OutputPhrases,
} from "./machine-state";
import { failoverNote, rpcHost } from "./rpc-host";
import type { ChainTable } from "./use-chain-read";

/**
 * Builds the MachineState a workshop scene runs on, and the X Layer reference
 * comparison beside it. Everything here is derived from the learner's circuit, the
 * switch positions and the chain table; nothing is stored.
 */

export type MachineOutputPort = MachinePort & { phrases: OutputPhrases };

export interface MachinePorts {
  inputs: MachinePort[];
  outputs: MachineOutputPort[];
}

/** A mission machine's ports in circuit pin order: inputs[i] is circuit input i. */
export function machinePorts(machine: MachineDefinition): MachinePorts {
  return {
    inputs: machine.inputs.map(({ name, label }) => ({ name, label })),
    outputs: machine.outputs.map(({ name, label, phrases, place }) => ({
      name,
      label,
      phrases: { ...phrases },
      ...(place === undefined ? {} : { place }),
    })),
  };
}

type Terminal = Extract<CircuitNode, { kind: "INPUT" | "OUTPUT" }>;

function terminals(circuit: Circuit, kind: Terminal["kind"]): Terminal[] {
  return circuit.nodes
    .filter((node): node is Terminal => node.kind === kind)
    .toSorted((a, b) => a.index - b.index);
}

/** Ports read from a circuit's own terminals, for the signal board: one switch per input, one lamp per output. */
export function circuitPorts(circuit: Circuit): MachinePorts {
  return {
    inputs: terminals(circuit, "INPUT").map((node) => ({
      name: node.name || node.id,
      label: nodeLabel(node),
    })),
    outputs: terminals(circuit, "OUTPUT").map((node) => {
      const label = nodeLabel(node);
      return {
        name: node.name || node.id,
        label,
        phrases: {
          on: `${label} lamp on`,
          off: `${label} lamp off`,
          floating: `${label} lamp has no signal`,
        },
      };
    }),
  };
}

/** A draft that holds a published module is previewed from that module's cached truth table. */
export function localSource(circuit: Circuit): LocalSource {
  return circuit.nodes.some((node) => node.kind === "MODULE")
    ? "LOCAL_REF_PREVIEW"
    : "LOCAL_DRAFT";
}

/** NAND gates and modules on the board: what the logic bay shows. Terminals are part of the machine. */
export function partCounts(circuit: Circuit): {
  nandCount: number;
  moduleCount: number;
} {
  return {
    nandCount: circuit.nodes.filter((node) => node.kind === "NAND").length,
    moduleCount: circuit.nodes.filter((node) => node.kind === "MODULE").length,
  };
}

/** Switch positions sized to `count` inputs: missing switches read 0, extra ones are dropped. */
export function fitBits(bits: readonly Bit[], count: number): Bit[] {
  return Array.from({ length: count }, (_, i) => bits[i] ?? 0);
}

interface WorkshopStateInput {
  ports: MachinePorts;
  bits: readonly Bit[];
  /** evaluate(circuit, bits) for the same bits, so the scene and the editor agree. */
  evaluation: Evaluation;
  source: LocalSource;
  chain: MachineState["chain"];
}

/** The workshop always drives the machine from the local draft; X Layer is only ever a second readout. */
export function workshopState({
  ports,
  bits,
  evaluation,
  source,
  chain,
}: WorkshopStateInput): MachineState {
  return {
    inputs: ports.inputs.map((port, i) => ({ ...port, bit: bits[i] ?? 0 })),
    outputs: ports.outputs.map((port) => ({
      ...port,
      phrases: { ...port.phrases },
    })),
    local: {
      source,
      outputs: ports.outputs.map((_, i) => evaluation.outputs[i] ?? null),
    },
    chain,
    driver: "local",
  };
}

/**
 * A published parent circuit the workshop's machine runs on instead of the draft: every switch
 * change asks X Layer to evaluate it, and its answer moves the machine.
 */
export interface ChainRun {
  ref: CircuitRef;
  /** CHAIN_USER_PUBLISHED for the learner's own tape-out, a parent label for a prepublished one. */
  source: ChainSource;
  /**
   * What the strip and the X Layer readout call it, where it follows an arrow or a heading: "your
   * circuit #4 on GateQuest", "prepublished demo composition #2 on GateQuest".
   */
  label: string;
  /** What a sentence calls it: "your circuit #4 on GateQuest", "the prepublished demo composition #2 on GateQuest". */
  sentence: string;
  /**
   * The parent's outputs per packed input, worked out in this browser from module tables. The
   * machine shows them, labelled local, until X Layer answers for the inputs on screen.
   */
  table: readonly (readonly Bit[])[];
  /** What a comparison calls that local preview: "the circuit you published". */
  subject: string;
}

/**
 * A parent's outputs per packed input, worked out in this browser by GateQuest's TAP-02 evaluator
 * from the curated modules' pinned netlists; null when it REFs a circuit outside the registry.
 */
export function previewTable(netlist: Netlist): Bit[][] | null {
  try {
    return netlistTruthTable(netlist, resolveCuratedCircuit);
  } catch (error) {
    // A REF this browser can't resolve leaves no local preview; X Layer's answers still drive
    // the machine.
    if (error instanceof EvaluationError || error instanceof NetlistError) {
      return null;
    }
    throw error;
  }
}

/**
 * A draft's truth table as bits, row i for packed input i; null while any output floats, which
 * no compiled circuit can do.
 */
export function settledTable(rows: readonly TruthTableRow[]): Bit[][] | null {
  const table: Bit[][] = [];
  for (const row of rows) {
    const bits = row.outputs.filter((value): value is Bit => value !== null);
    if (bits.length !== row.outputs.length) return null;
    table.push(bits);
  }
  return table;
}

interface ChainRunStateInput {
  ports: MachinePorts;
  bits: readonly Bit[];
  run: ChainRun;
  /** The single-row eval for these inputs. */
  read: ChainRead;
}

/** The machine driven by a published parent: X Layer moves it, the local table previews it. */
export function chainRunState({
  ports,
  bits,
  run,
  read,
}: ChainRunStateInput): MachineState {
  const inputs = ports.inputs.map((port, i) => ({
    ...port,
    bit: bits[i] ?? 0,
  }));
  const row = run.table[bitsToIndex(inputs.map((input) => input.bit))];
  return {
    inputs,
    outputs: ports.outputs.map((port) => ({
      ...port,
      phrases: { ...port.phrases },
    })),
    local: {
      source: "LOCAL_REF_PREVIEW",
      outputs: ports.outputs.map((_, i) => row?.[i] ?? null),
      subject: run.subject,
    },
    chain: {
      source: run.source,
      target: { ...run.ref, label: run.label },
      read,
    },
    driver: "chain",
  };
}

function nodeIdentity(node: CircuitNode): string {
  switch (node.kind) {
    case "INPUT":
    case "OUTPUT":
      return `${node.id}|${node.kind}|${node.index}`;
    case "NAND":
      return `${node.id}|NAND`;
    case "MODULE": {
      const { cpu, circuitId, nIn, nOut, truthTable } = node.module;
      return `${node.id}|MODULE|${cpu.toLowerCase()}/${circuitId}|${nIn}|${nOut}|${JSON.stringify(truthTable ?? null)}`;
    }
  }
}

/**
 * What the circuit computes from: its parts and wires, ignoring where they sit. Two
 * boards with the same key give the same outputs on every row, so a result checked
 * against one key is still true while the key is unchanged.
 */
export function boardKey(circuit: Circuit): string {
  const nodes = circuit.nodes.map(nodeIdentity).toSorted();
  const wires = circuit.wires
    .map(
      (wire) =>
        `${wire.from.node}:${wire.from.pin}>${wire.to.node}:${wire.to.pin}`,
    )
    .toSorted();
  return JSON.stringify([nodes, wires]);
}

/** boardKey plus every part's position: whether two boards look identical. */
export function layoutKey(circuit: Circuit): string {
  const positions = circuit.nodes
    .map((node) => `${node.id}@${node.position.x},${node.position.y}`)
    .toSorted();
  return JSON.stringify([boardKey(circuit), positions]);
}

/**
 * One undoable step that turns `current` into `target`: every wire and part comes off
 * and the target's parts and wires go on. Null when the boards already look the same.
 */
export function replaceBoardCommand(
  current: Circuit,
  target: Circuit,
): Command | null {
  if (layoutKey(current) === layoutKey(target)) return null;
  const commands: Command[] = [
    ...current.wires.map(
      (wire): Command => ({ type: "disconnect", wireId: wire.id }),
    ),
    ...current.nodes.map(
      (node): Command => ({ type: "removeNode", nodeId: node.id }),
    ),
    ...target.nodes.map(
      (node): Command => ({ type: "addNode", node: structuredClone(node) }),
    ),
    ...target.wires.map(
      (wire): Command => ({ type: "connect", wire: structuredClone(wire) }),
    ),
  ];
  return { type: "batch", commands };
}

/**
 * The X Layer reference as the scene's second readout. A comparison only counts while the
 * draft is the one it was asked for: once the draft changes, the scene shows no X Layer
 * value, no pending comparison and no failure for it, because none of them is about the
 * board on screen any more. A row read while the draft gives no signal still shows: the
 * readouts and narrate() say there is nothing local to compare it with, never that it is
 * the same.
 */
export function referenceRead(
  table: ChainTable,
  bits: readonly Bit[],
  comparisonCurrent: boolean,
): ChainRead | null {
  if (table.status === "idle" || !comparisonCurrent) return null;
  switch (table.status) {
    case "pending":
      return {
        status: "pending",
        inputs: [...bits],
        startedAt: table.startedAt,
      };
    case "error":
      return {
        status: "error",
        inputs: [...bits],
        code: table.code,
        message: table.message,
        retryable: table.retryable,
      };
    case "done": {
      const row = table.rows.find((evaluation) =>
        sameBits(evaluation.inputs, bits),
      );
      return row
        ? {
            status: "done",
            inputs: [...row.inputs],
            evaluation: row,
            elapsedMs: table.elapsedMs,
          }
        : null;
    }
  }
}

export function referenceChain(
  target: ChainTarget,
  read: ChainRead | null,
): MachineState["chain"] {
  return read === null ? null : { source: "CHAIN_REFERENCE", target, read };
}

export type RowVerdict = "match" | "differs" | "no-signal";

export interface ComparedRow {
  inputs: Bit[];
  packedInput: Hex;
  /** The draft's outputs when the comparison was asked for. */
  local: Signal[];
  /** What eval returned on X Layer for the same inputs. */
  chain: Bit[];
  verdict: RowVerdict;
}

/** A row only matches when every local output is settled and equal to the chain's bit. */
export function rowVerdict(
  local: readonly Signal[],
  chain: readonly Bit[],
): RowVerdict {
  if (local.some((value) => value === null)) return "no-signal";
  const same =
    local.length === chain.length &&
    local.every((value, i) => value === chain[i]);
  return same ? "match" : "differs";
}

/** Pairs each chain row with the draft's outputs for the same packed input. */
export function compareRows(
  local: readonly (readonly Signal[])[],
  rows: readonly ChainEvaluation[],
): ComparedRow[] {
  return rows.map((row) => {
    const draft = [...(local[bitsToIndex(row.inputs)] ?? [])];
    return {
      inputs: [...row.inputs],
      packedInput: row.packedInput,
      local: draft,
      chain: [...row.outputs],
      verdict: rowVerdict(draft, row.outputs),
    };
  });
}

export interface ComparisonReceipt {
  blockNumber: bigint;
  rpcUrl: string;
  rpcHost: string;
  /** Milliseconds from the request to the answer for every row, measured in this browser. */
  elapsedMs: number;
  /** The eth_calls' own time on the endpoint that answered; one call carries up to 32 rows. */
  callMs: number;
  calls: number;
  /** "after rpc.xlayer.tech gave no answer", or null when the first endpoint answered. */
  failover: string | null;
  /** Row 0 as asked, for the calldata and the reproduce command. */
  first: ChainEvaluation;
}

/** Every row of one evaluateMany comes from one block and one endpoint, so row 0 speaks for all. */
export function comparisonReceipt(
  rows: readonly ChainEvaluation[],
  elapsedMs: number,
): ComparisonReceipt | null {
  const [first] = rows;
  if (first === undefined) return null;
  const calls = new Map<string, number>();
  for (const row of rows) {
    calls.set(`${row.startedAt}:${row.completedAt}`, row.latencyMs);
  }
  return {
    blockNumber: first.blockNumber,
    rpcUrl: first.rpcUrl,
    rpcHost: rpcHost(first.rpcUrl),
    elapsedMs,
    callMs: [...calls.values()].reduce((sum, ms) => sum + ms, 0),
    calls: calls.size,
    failover: failoverNote(first.rpcUrl),
    first,
  };
}

/** The direct call a reviewer can repeat with Foundry, pinned to the block the row ran at. */
export function castCommand(evaluation: ChainEvaluation): string {
  return `cast call ${evaluation.cpu} "eval(uint256,bytes)(bytes)" ${evaluation.id} ${evaluation.packedInput} --block ${evaluation.blockNumber} --rpc-url ${evaluation.rpcUrl}`;
}
