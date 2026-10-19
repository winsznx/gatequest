import {
  buildGraph,
  type CircuitGraph,
  driversOf,
  fanInCone,
  reaches,
  stronglyConnected,
} from "./graph";
import { CIRCUIT_LIMITS } from "./limits";
import {
  moduleCircuitKey,
  moduleDisagreement,
  moduleProblem,
} from "./module-binding";
import { describePin, nodeLabel, pinDirection } from "./pins";
import type {
  Circuit,
  CircuitNode,
  ConnectCheck,
  Issue,
  NodeId,
  PinRef,
} from "./types";

type IoNode = Extract<CircuitNode, { kind: "INPUT" | "OUTPUT" }>;
type ModuleNode = Extract<CircuitNode, { kind: "MODULE" }>;

const LIST_LIMIT = 4;

/** Every problem in the draft. Errors block compile and publish; warnings only inform. */
export function validate(circuit: Circuit): Issue[] {
  const graph = buildGraph(circuit);
  const cone = fanInCone(graph);
  return [
    ...duplicateIds(circuit),
    ...wireFaults(graph),
    ...overdrivenPins(graph),
    ...selfLoops(graph),
    ...cycles(graph),
    ...indexIssues(graph, "INPUT"),
    ...indexIssues(graph, "OUTPUT"),
    ...sizeIssues(circuit, graph),
    ...moduleIssues(graph),
    ...moduleConflicts(graph),
    ...connectionIssues(graph, cone),
    ...unusedGates(graph, cone),
  ];
}

export function canConnect(
  circuit: Circuit,
  from: PinRef,
  to: PinRef,
): ConnectCheck {
  const graph = buildGraph(circuit);
  const fromNode = graph.byId.get(from.node);
  const toNode = graph.byId.get(to.node);
  if (fromNode === undefined) return refuse(missingPart(from.node));
  if (toNode === undefined) return refuse(missingPart(to.node));

  const fromDirection = pinDirection(fromNode, from.pin);
  const toDirection = pinDirection(toNode, to.pin);
  if (fromDirection === undefined) {
    return refuse(missingPin(fromNode, from.pin));
  }
  if (toDirection === undefined) {
    return refuse(missingPin(toNode, to.pin));
  }
  if (fromDirection !== "out" || toDirection !== "in") {
    return refuse("Wires run from an output pin to an input pin.");
  }
  if (from.node === to.node) {
    return refuse(
      `${nodeLabel(fromNode)} can't feed its own input. Wire it to a different gate.`,
    );
  }
  // A wire from a deleted part or a missing pin drives nothing; validate()
  // reports it on its own, and calls this pin unconnected.
  if (driversOf(graph, to).length > 0) {
    return refuse("This pin already has an input. Remove that wire first.");
  }
  if (reaches(graph, to.node, from.node)) {
    return refuse("That wire would loop the signal back into itself.");
  }
  return { ok: true };
}

function duplicateIds(circuit: Circuit): Issue[] {
  const nodeIssues = repeated(circuit.nodes.map((node) => node.id)).map(
    (id): Issue => ({
      code: "DUPLICATE_ID",
      severity: "error",
      nodeIds: [id],
      message: `More than one part uses the id "${id}". Delete the extra part and add it again.`,
    }),
  );
  const wireIssues = repeated(circuit.wires.map((wire) => wire.id)).map(
    (id): Issue => ({
      code: "DUPLICATE_ID",
      severity: "error",
      wireIds: [id],
      message: `More than one wire uses the id "${id}". Delete the extra wire and draw it again.`,
    }),
  );
  return [...nodeIssues, ...wireIssues];
}

function wireFaults(graph: CircuitGraph): Issue[] {
  const issues: Issue[] = [];
  for (const { wire, fault } of graph.faults) {
    const fromNode = graph.byId.get(wire.from.node);
    const toNode = graph.byId.get(wire.to.node);
    if (
      fault === "unknown-node" ||
      fromNode === undefined ||
      toNode === undefined
    ) {
      const missing = unique([wire.from.node, wire.to.node]).filter(
        (id) => !graph.byId.has(id),
      );
      const parts = formatList(missing.map((id) => `"${id}"`));
      const verb = missing.length > 1 ? "are" : "is";
      issues.push({
        code: "UNKNOWN_NODE",
        severity: "error",
        wireIds: [wire.id],
        message: `A wire is attached to ${parts}, which ${verb} no longer on the board. Delete that wire.`,
      });
      continue;
    }
    if (fault === "unknown-pin") {
      for (const [node, pin] of [
        [fromNode, wire.from.pin],
        [toNode, wire.to.pin],
      ] as const) {
        if (pinDirection(node, pin) !== undefined) continue;
        issues.push({
          code: "UNKNOWN_PIN",
          severity: "error",
          nodeIds: [node.id],
          wireIds: [wire.id],
          message: `${missingPin(node, pin)} Delete that wire.`,
        });
      }
      continue;
    }
    issues.push({
      code: "DIRECTION",
      severity: "error",
      nodeIds: unique([fromNode.id, toNode.id]),
      wireIds: [wire.id],
      message: `The wire from ${describePin(fromNode, wire.from.pin)} to ${describePin(toNode, wire.to.pin)} runs the wrong way. Wires run from an output pin to an input pin, so delete it and redraw it.`,
    });
  }
  return issues;
}

function overdrivenPins(graph: CircuitGraph): Issue[] {
  const issues: Issue[] = [];
  for (const wires of graph.drivers.values()) {
    if (wires.length < 2) continue;
    const target = wires[0]?.to;
    const node = target === undefined ? undefined : graph.byId.get(target.node);
    if (target === undefined || node === undefined) continue;
    issues.push({
      code: "PIN_ALREADY_DRIVEN",
      severity: "error",
      nodeIds: [node.id],
      wireIds: wires.map((wire) => wire.id),
      message: `${describePin(node, target.pin)} has ${wires.length} wires coming in. Keep one and remove the others.`,
    });
  }
  return issues;
}

function selfLoops(graph: CircuitGraph): Issue[] {
  const issues: Issue[] = [];
  for (const wire of graph.wires) {
    const node = graph.byId.get(wire.from.node);
    if (wire.from.node !== wire.to.node || node === undefined) continue;
    issues.push({
      code: "SELF_LOOP",
      severity: "error",
      nodeIds: [node.id],
      wireIds: [wire.id],
      message: `${nodeLabel(node)} is wired into its own input. Remove that wire.`,
    });
  }
  return issues;
}

function cycles(graph: CircuitGraph): Issue[] {
  const position = new Map(graph.nodes.map((node, i) => [node.id, i]));
  const firstPosition = (ids: readonly NodeId[]): number =>
    Math.min(...ids.map((id) => position.get(id) ?? Number.POSITIVE_INFINITY));

  return stronglyConnected(graph)
    .filter((component) => component.length > 1)
    .toSorted((a, b) => firstPosition(a) - firstPosition(b))
    .map((component): Issue => {
      const members = new Set(component);
      const nodes = graph.nodes.filter((node) => members.has(node.id));
      const wireIds = graph.wires
        .filter(
          (wire) =>
            wire.from.node !== wire.to.node &&
            members.has(wire.from.node) &&
            members.has(wire.to.node),
        )
        .map((wire) => wire.id);
      return {
        code: "CYCLE",
        severity: "error",
        nodeIds: nodes.map((node) => node.id),
        wireIds,
        message: `${formatList(nodes.map(nodeLabel))} feed each other in a loop, so the signal never settles. Remove one of the wires between them.`,
      };
    });
}

function indexIssues(graph: CircuitGraph, kind: IoNode["kind"]): Issue[] {
  const nodes = graph.nodes.filter(
    (node): node is IoNode => node.kind === kind,
  );
  const count = nodes.length;
  const users = new Map<number, IoNode[]>();
  for (const node of nodes) {
    users.set(node.index, [...(users.get(node.index) ?? []), node]);
  }
  const offenders = nodes.filter(
    (node) =>
      !Number.isInteger(node.index) ||
      node.index < 0 ||
      node.index >= count ||
      (users.get(node.index)?.length ?? 0) > 1,
  );
  if (offenders.length === 0) return [];

  const noun = kind === "INPUT" ? "input" : "output";
  const rule =
    count === 1
      ? `The only ${noun} must be number 0.`
      : `Each ${noun} needs its own number from 0 to ${count - 1}.`;
  return [
    {
      code: kind === "INPUT" ? "INPUT_INDEX" : "OUTPUT_INDEX",
      severity: "error",
      nodeIds: offenders.map((node) => node.id),
      message: `${rule} Renumber ${formatList(offenders.map(nodeLabel))}.`,
    },
  ];
}

function sizeIssues(circuit: Circuit, graph: CircuitGraph): Issue[] {
  const issues: Issue[] = [];
  const tooLarge = (message: string, nodeIds?: NodeId[]): void => {
    issues.push({
      code: "TOO_LARGE",
      severity: "error",
      message,
      ...(nodeIds === undefined ? {} : { nodeIds }),
    });
  };

  if (circuit.nodes.length > CIRCUIT_LIMITS.nodes) {
    tooLarge(
      `This circuit has ${circuit.nodes.length} parts, more than the ${CIRCUIT_LIMITS.nodes} allowed. Remove some gates.`,
    );
  }
  const inputs = graph.nodes.filter((node) => node.kind === "INPUT");
  if (inputs.length > CIRCUIT_LIMITS.inputs) {
    tooLarge(
      `This circuit has ${inputs.length} inputs, more than the ${CIRCUIT_LIMITS.inputs} allowed. Remove an input.`,
      inputs.map((node) => node.id),
    );
  }
  const outputs = graph.nodes.filter((node) => node.kind === "OUTPUT");
  if (outputs.length > CIRCUIT_LIMITS.outputs) {
    tooLarge(
      `This circuit has ${outputs.length} outputs, more than the ${CIRCUIT_LIMITS.outputs} allowed. Remove an output.`,
      outputs.map((node) => node.id),
    );
  }
  for (const node of graph.nodes) {
    if (node.kind !== "MODULE") continue;
    const { nIn } = node.module;
    if (Number.isNaN(nIn) || nIn <= CIRCUIT_LIMITS.moduleInputs) continue;
    tooLarge(
      `${nodeLabel(node)} has ${nIn} inputs; modules can have at most ${CIRCUIT_LIMITS.moduleInputs} here. Use a smaller module.`,
      [node.id],
    );
  }
  return issues;
}

function moduleIssues(graph: CircuitGraph): Issue[] {
  const issues: Issue[] = [];
  for (const node of graph.nodes) {
    if (node.kind !== "MODULE") continue;
    const label = nodeLabel(node);
    const problem = moduleProblem(node.module);
    if (problem !== undefined) {
      issues.push({
        code: "MODULE_PIN_MISMATCH",
        severity: "error",
        nodeIds: [node.id],
        message: `${label} ${problem}. Reload the module from X Layer.`,
      });
    }
    if (node.module.truthTable === undefined) {
      issues.push({
        code: "MODULE_UNREAD",
        severity: "warning",
        nodeIds: [node.id],
        message: `${label} hasn't been read from X Layer yet, so its outputs show as unknown. Load the module to preview it.`,
      });
    }
  }
  return issues;
}

/**
 * Modules that name one chain circuit must describe it alike. A binding with
 * its own problem is left to moduleIssues, so it is reported once.
 */
function moduleConflicts(graph: CircuitGraph): Issue[] {
  const byCircuit = new Map<string, ModuleNode[]>();
  for (const node of graph.nodes) {
    if (node.kind !== "MODULE" || moduleProblem(node.module) !== undefined) {
      continue;
    }
    const key = moduleCircuitKey(node.module);
    byCircuit.set(key, [...(byCircuit.get(key) ?? []), node]);
  }
  const issues: Issue[] = [];
  for (const nodes of byCircuit.values()) {
    const disagreement = moduleDisagreement(nodes.map((node) => node.module));
    if (disagreement === undefined) continue;
    issues.push({
      code: "MODULE_PIN_MISMATCH",
      severity: "error",
      nodeIds: nodes.map((node) => node.id),
      message: `${moduleNames(nodes)} use the same X Layer circuit but ${disagreement}. Reload them from X Layer.`,
    });
  }
  return issues;
}

function connectionIssues(
  graph: CircuitGraph,
  cone: ReadonlySet<NodeId>,
): Issue[] {
  const issues: Issue[] = [];
  for (const node of graph.nodes) {
    for (const pin of graph.pins.get(node.id)?.inputs ?? []) {
      if (driversOf(graph, { node: node.id, pin }).length > 0) continue;
      if (node.kind === "OUTPUT") {
        issues.push({
          code: "UNDRIVEN_OUTPUT",
          severity: "error",
          nodeIds: [node.id],
          message: `${nodeLabel(node)} isn't connected to anything. Wire a gate's output into it.`,
        });
        continue;
      }
      const feedsOutput = cone.has(node.id);
      issues.push({
        code: "UNCONNECTED_INPUT",
        severity: feedsOutput ? "error" : "warning",
        nodeIds: [node.id],
        message: feedsOutput
          ? `${describePin(node, pin)} is not connected. Wire an input or another gate's output into it.`
          : `${describePin(node, pin)} is not connected. Wire it up before this gate feeds an output.`,
      });
    }
  }
  return issues;
}

function unusedGates(graph: CircuitGraph, cone: ReadonlySet<NodeId>): Issue[] {
  return graph.nodes
    .filter(
      (node) =>
        (node.kind === "NAND" || node.kind === "MODULE") && !cone.has(node.id),
    )
    .map(
      (node): Issue => ({
        code: "UNUSED_GATE",
        severity: "warning",
        nodeIds: [node.id],
        message: `${nodeLabel(node)} doesn't feed any output, so it will be left out when you publish. Wire it toward an output or delete it.`,
      }),
    );
}

function refuse(reason: string): ConnectCheck {
  return { ok: false, reason };
}

function missingPart(id: NodeId): string {
  return `There is no part "${id}" on the board.`;
}

function missingPin(node: CircuitNode, pin: string): string {
  return `${nodeLabel(node)} has no pin "${pin}".`;
}

/** "XOR and Parity", or "The 2 XOR modules" when every one has the same label. */
function moduleNames(nodes: readonly ModuleNode[]): string {
  const labels = unique(nodes.map(nodeLabel));
  const [only] = labels;
  return labels.length === 1 && only !== undefined
    ? `The ${nodes.length} ${only} modules`
    : formatList(labels);
}

function repeated(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const repeats = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) repeats.add(id);
    seen.add(id);
  }
  return [...repeats];
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

/** "A", "A and B", "A, B and C", "A, B, C, D and 3 more". */
function formatList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length > LIST_LIMIT) {
    const shown = items.slice(0, LIST_LIMIT).join(", ");
    return `${shown} and ${items.length - LIST_LIMIT} more`;
  }
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}
