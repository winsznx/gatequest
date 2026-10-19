import {
  type Bit,
  type CircuitRef,
  type CircuitResolver,
  checkNetlist,
  circuitStats,
  type Element,
  encodeNetlist,
  evaluateCombinational,
  type Hex,
  type Netlist,
  type NetlistIssue,
  type NetlistIssueCode,
  netlistDigest,
  type RefElement,
} from "@gatequest/tapeout";
import { LogicError } from "./errors";
import { semanticRows } from "./evaluate";
import {
  buildGraph,
  type CircuitGraph,
  consumersOf,
  driversOf,
  fanInCone,
  soleDriver,
} from "./graph";
import { pinKey } from "./pins";
import type {
  Circuit,
  CircuitNode,
  CompileResult,
  Issue,
  IssueCode,
  NodeId,
  PinRef,
  Signal,
} from "./types";
import { validate } from "./validate";

type CompiledDraft = Extract<CompileResult, { ok: true }>;
type GateNode = Extract<CircuitNode, { kind: "NAND" | "MODULE" }>;
type ModuleNode = Extract<CircuitNode, { kind: "MODULE" }>;
type IoNode = Extract<CircuitNode, { kind: "INPUT" | "OUTPUT" }>;

/** Signals 0 and 1 are the constants; input i is signal 2 + i (TAP-02 §2). */
const FIRST_INPUT_SIGNAL = 2;

/**
 * Closest editor category for a netlist the compiler built but TapeOut would
 * reject. Only reachable through a compiler bug, so publishing fails closed.
 */
const ISSUE_CODE_FOR: Record<NetlistIssueCode, IssueCode> = {
  "bad opcode": "TOO_LARGE",
  "truncated record": "TOO_LARGE",
  "no outputs": "UNDRIVEN_OUTPUT",
  "too many pins": "TOO_LARGE",
  "too few signals for outputs": "UNDRIVEN_OUTPUT",
  "NAND: future signal": "CYCLE",
  "REF: future signal": "CYCLE",
  "LATCH d out of range": "UNKNOWN_PIN",
  "REF: unresolved": "MODULE_PIN_MISMATCH",
  "REF: pin mismatch": "MODULE_PIN_MISMATCH",
  "size overflow": "TOO_LARGE",
  "too many signals": "TOO_LARGE",
};

/**
 * Compiles the output cone of a draft to TAP-02 netlist bytes. Scheduling is
 * Kahn's algorithm with ties broken by node order, so a draft always produces
 * the same bytes and digest.
 */
export function compile(circuit: Circuit): CompileResult {
  const errors = validate(circuit).filter(
    (issue) => issue.severity === "error",
  );
  if (errors.length > 0) return { ok: false, issues: errors };

  const graph = buildGraph(circuit);
  const inputs = graph.nodes.filter(isKind("INPUT")).toSorted(byIndex);
  const outputs = graph.nodes.filter(isKind("OUTPUT")).toSorted(byIndex);
  if (outputs.length === 0) return { ok: false, issues: [noOutputs()] };

  const taps = outputs.map((output) => ({
    sink: { node: output.id, pin: "in" },
    source: requireDriver(graph, { node: output.id, pin: "in" }),
  }));
  const cone = fanInCone(graph);
  const gates = graph.nodes.filter(
    (node): node is GateNode => isGate(node) && cone.has(node.id),
  );
  const tail = directTail(
    graph,
    cone,
    taps.map((tap) => tap.source),
  );
  const order =
    tail === undefined
      ? schedule(graph, gates)
      : [
          ...schedule(
            graph,
            gates.filter((gate) => !tail.includes(gate)),
          ),
          ...tail,
        ];

  const signalOf: Record<string, number> = {};
  const elements: Element[] = [];
  let nextSignal = FIRST_INPUT_SIGNAL + inputs.length;
  const signal = (ref: PinRef): number => {
    const value = signalOf[pinKey(ref)];
    if (value === undefined) {
      throw invariant(`${pinKey(ref)} has no signal yet`);
    }
    return value;
  };
  const emit = (element: Element, produced: number): number => {
    elements.push(element);
    const first = nextSignal;
    nextSignal += produced;
    return first;
  };

  for (const input of inputs) {
    signalOf[pinKey({ node: input.id, pin: "out" })] =
      FIRST_INPUT_SIGNAL + input.index;
  }
  for (const gate of order) {
    const pins = graph.pins.get(gate.id) ?? { inputs: [], outputs: [] };
    const ins = pins.inputs.map((pin) => {
      const ref = { node: gate.id, pin };
      const value = signal(requireDriver(graph, ref));
      signalOf[pinKey(ref)] = value;
      return value;
    });
    const element = gate.kind === "NAND" ? nandOf(ins) : refOf(gate, ins);
    const first = emit(element, pins.outputs.length);
    for (const [j, pin] of pins.outputs.entries()) {
      signalOf[pinKey({ node: gate.id, pin })] = first + j;
    }
  }
  const outputSignals = taps.map(({ sink, source }) => {
    const value = signal(source);
    signalOf[pinKey(sink)] = value;
    return value;
  });

  let bufferedOutputs = 0;
  if (tail === undefined) {
    const inverted = outputSignals.map((s) =>
      emit({ op: "NAND", a: s, b: s }, 1),
    );
    for (const n of inverted) emit({ op: "NAND", a: n, b: n }, 1);
    bufferedOutputs = outputs.length;
  }

  const netlist: Netlist = {
    nIn: inputs.length,
    nOut: outputs.length,
    elements,
  };
  // REF pin counts need the children; validate() has already checked each
  // binding and that bindings of one circuit agree.
  const rejected = checkNetlist(netlist)
    .filter((issue) => issue.code !== "REF: unresolved")
    .map(fromNetlistIssue);
  if (rejected.length > 0) return { ok: false, issues: rejected };

  const encoded = encodeNetlist(elements);
  return {
    ok: true,
    netlist,
    bytes: toHex(encoded),
    digest: netlistDigest(encoded),
    signalOf,
    nandCount: elements.filter((element) => element.op === "NAND").length,
    refCount: elements.filter((element) => element.op === "REF").length,
    bufferedOutputs,
  };
}

/**
 * Evaluates the semantic graph and the compiled netlist on every input row and
 * compares them, so a bug in either evaluator cannot validate itself.
 */
export function verifyCompiled(
  circuit: Circuit,
  compiled: CompiledDraft,
  resolve: CircuitResolver,
): { equivalent: boolean; mismatchedRows: number[]; unresolved: CircuitRef[] } {
  const { netlist } = compiled;
  const rows = semanticRows(circuit, netlist.nIn);
  // Rows that cannot be checked count as mismatched, so a caller that only
  // reads mismatchedRows still fails closed.
  const everyRow = rows.map((row) => row.index);

  if (!fitsNetlist(circuit, netlist)) {
    return { equivalent: false, mismatchedRows: everyRow, unresolved: [] };
  }
  const unresolved = missingChildren(netlist, resolve);
  if (unresolved.length > 0) {
    return { equivalent: false, mismatchedRows: everyRow, unresolved };
  }
  const comparable =
    checkNetlist(netlist, resolve).length === 0 &&
    circuitStats(netlist, resolve).nState === 0;
  if (!comparable) {
    return { equivalent: false, mismatchedRows: everyRow, unresolved };
  }

  const mismatchedRows = rows
    .filter(
      (row) =>
        !sameOutputs(
          row.outputs,
          evaluateCombinational(netlist, row.inputs, resolve),
        ),
    )
    .map((row) => row.index);
  return {
    equivalent: mismatchedRows.length === 0,
    mismatchedRows,
    unresolved,
  };
}

/**
 * The processor reads outputs as the last nOut signals. The gates driving the
 * outputs can go last, in output order, when each one's outputs land in pin
 * order on consecutive outputs and no gate in the cone reads them. Otherwise
 * the caller appends NOT-NOT buffers.
 */
function directTail(
  graph: CircuitGraph,
  cone: ReadonlySet<NodeId>,
  sources: readonly PinRef[],
): GateNode[] | undefined {
  const tail: GateNode[] = [];
  let k = 0;
  while (k < sources.length) {
    const source = sources[k];
    const gate = source === undefined ? undefined : graph.byId.get(source.node);
    if (gate === undefined || !isGate(gate) || tail.includes(gate)) {
      return undefined;
    }
    const pins = graph.pins.get(gate.id)?.outputs ?? [];
    const lined = pins.every((pin, j) => {
      const candidate = sources[k + j];
      return candidate?.node === gate.id && candidate.pin === pin;
    });
    const readByGate = pins.some((pin) =>
      consumersOf(graph, { node: gate.id, pin }).some((wire) =>
        cone.has(wire.to.node),
      ),
    );
    if (pins.length === 0 || !lined || readByGate) return undefined;
    tail.push(gate);
    k += pins.length;
  }
  return tail;
}

/** Kahn's algorithm; among ready gates the earliest in node order goes first. */
function schedule(graph: CircuitGraph, gates: readonly GateNode[]): GateNode[] {
  const members = new Set(gates.map((gate) => gate.id));
  const waiting = new Map(
    gates.map((gate) => [gate.id, upstreamCount(graph, gate, members)]),
  );
  const done = new Set<NodeId>();
  const order: GateNode[] = [];
  while (order.length < gates.length) {
    const ready = gates.find(
      (gate) => !done.has(gate.id) && waiting.get(gate.id) === 0,
    );
    if (ready === undefined) throw invariant("the output cone contains a loop");
    order.push(ready);
    done.add(ready.id);
    for (const pin of graph.pins.get(ready.id)?.outputs ?? []) {
      for (const wire of consumersOf(graph, { node: ready.id, pin })) {
        const count = waiting.get(wire.to.node);
        if (count !== undefined) waiting.set(wire.to.node, count - 1);
      }
    }
  }
  return order;
}

function upstreamCount(
  graph: CircuitGraph,
  gate: GateNode,
  members: ReadonlySet<NodeId>,
): number {
  let count = 0;
  for (const pin of graph.pins.get(gate.id)?.inputs ?? []) {
    for (const wire of driversOf(graph, { node: gate.id, pin })) {
      if (members.has(wire.from.node)) count += 1;
    }
  }
  return count;
}

function nandOf(ins: readonly number[]): Element {
  const [a, b] = ins;
  if (a === undefined || b === undefined || ins.length !== 2) {
    throw invariant(`a NAND needs 2 input signals, got ${ins.length}`);
  }
  return { op: "NAND", a, b };
}

function refOf(node: ModuleNode, ins: number[]): RefElement {
  const { cpu, circuitId, nIn, nOut } = node.module;
  return { op: "REF", cpu, id: BigInt(circuitId), nIns: nIn, nOuts: nOut, ins };
}

function fromNetlistIssue(issue: NetlistIssue): Issue {
  const where =
    issue.element === undefined ? "" : ` at element ${issue.element}`;
  return {
    code: ISSUE_CODE_FOR[issue.code],
    severity: "error",
    message: `TapeOut would reject the compiled netlist ("${issue.code}"${where}), so it can't be published. ${issue.message}`,
  };
}

function noOutputs(): Issue {
  return {
    code: "UNDRIVEN_OUTPUT",
    severity: "error",
    message:
      "This circuit has no outputs. Add an output and wire a gate into it before publishing.",
  };
}

/**
 * Whether the draft could have compiled to `netlist`. Rows only span the
 * netlist's inputs and the draft reads any input past them as 0, so a stale
 * netlist with fewer inputs would otherwise compare equal.
 */
function fitsNetlist(circuit: Circuit, netlist: Netlist): boolean {
  if (validate(circuit).some((issue) => issue.severity === "error")) {
    return false;
  }
  const { nodes } = buildGraph(circuit);
  return (
    nodes.filter(isKind("INPUT")).length === netlist.nIn &&
    nodes.filter(isKind("OUTPUT")).length === netlist.nOut
  );
}

/** Every REF the netlist reaches, directly or through children, that the resolver cannot supply. */
function missingChildren(
  netlist: Netlist,
  resolve: CircuitResolver,
): CircuitRef[] {
  const missing: CircuitRef[] = [];
  const seen = new Set<string>();
  const pending: Netlist[] = [netlist];
  for (
    let current = pending.pop();
    current !== undefined;
    current = pending.pop()
  ) {
    for (const element of current.elements) {
      if (element.op !== "REF") continue;
      const key = `${element.cpu.toLowerCase()}/${element.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const ref = { cpu: element.cpu, id: element.id };
      const child = resolve(ref);
      if (child === undefined) missing.push(ref);
      else pending.push(child);
    }
  }
  return missing;
}

function sameOutputs(
  semantic: readonly Signal[],
  compiled: readonly Bit[],
): boolean {
  return (
    semantic.length === compiled.length &&
    semantic.every((value, i) => value !== null && value === compiled[i])
  );
}

function requireDriver(graph: CircuitGraph, ref: PinRef): PinRef {
  const driver = soleDriver(graph, ref);
  if (driver === undefined) {
    throw invariant(`${pinKey(ref)} has no single driver`);
  }
  return driver;
}

function invariant(detail: string): LogicError {
  return new LogicError(
    "INVARIANT",
    `The compiler reached an impossible state (${detail}). This is a GateQuest bug; nothing was compiled.`,
  );
}

function isKind<K extends IoNode["kind"]>(
  kind: K,
): (node: CircuitNode) => node is Extract<CircuitNode, { kind: K }> {
  return (node): node is Extract<CircuitNode, { kind: K }> =>
    node.kind === kind;
}

function isGate(node: CircuitNode): node is GateNode {
  return node.kind === "NAND" || node.kind === "MODULE";
}

function byIndex(a: IoNode, b: IoNode): number {
  return a.index - b.index;
}

function toHex(bytes: Uint8Array): Hex {
  let digits = "";
  for (const byte of bytes) digits += byte.toString(16).padStart(2, "0");
  return `0x${digits}`;
}
