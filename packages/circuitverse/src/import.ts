import {
  CIRCUIT_LIMITS,
  type Circuit,
  evaluate,
  validate,
} from "@gatequest/logic";
import {
  analyseScope,
  describe,
  error,
  type GateElement,
  type InputElement,
  notice,
  type OutputElement,
  type ScopeAnalysis,
  type ScopeModel,
  scopeLabel,
} from "./analyse";
import { isJsonObject } from "./json";
import { type LayoutOwner, layoutCircuit } from "./layout";
import {
  buildCircuit,
  type CircuitPort,
  inputNodeId,
  lowerToNand,
  type NandRecord,
  nandNodeId,
  outputNodeId,
} from "./lower";
import type {
  CvProject,
  CvScope,
  CvScopeSummary,
  ImportedPort,
  ImportIssue,
  ImportOptions,
  ImportReport,
  ImportResult,
  NodeProvenance,
  TestbenchReplay,
  TestbenchSummary,
  TruthRow,
} from "./report";
import {
  type Cone,
  coneOf,
  evaluateGates,
  orderGates,
  rowBits,
} from "./simulate";
import { replayTestData, testDataSchema } from "./testbench";
import { count, formatList } from "./text";

/** The PRD's importer allowlist: one scope, 1 to 4 Boolean inputs, 1 or 2 selected outputs. */
export const IMPORT_LIMITS = {
  inputs: { min: 1, max: 4 },
  outputs: { min: 1, max: 2 },
} as const;

type Selection =
  | { ok: true; outputs: OutputElement[]; countIssues: ImportIssue[] }
  | { ok: false; issues: ImportIssue[] };

interface Plan {
  cone: Cone;
  order: GateElement[];
  records: NandRecord[];
}

type Planned =
  | { ok: true; plan: Plan }
  | { ok: false; issues: ImportIssue[]; nandCount: number };

/** One summary per scope, in file order, saying whether it can be imported and why not. */
export function listScopes(project: CvProject): CvScopeSummary[] {
  return project.scopes.map((scope) => {
    const analysis = analyseScope(project, scope);
    const reasons = analysis.outcome.ok
      ? importableReasons(scope, analysis.outcome.model)
      : analysis.outcome.issues;
    return {
      id: scope.id,
      name: scope.name,
      elements: analysis.elements,
      inputs: analysis.inputPorts,
      outputs: analysis.outputPorts,
      unsupported: analysis.unsupported,
      supported: reasons.length === 0,
      reasons,
    };
  });
}

/**
 * Imports the logic cone of the selected outputs of one scope as a NAND-only circuit, then
 * checks it: a gate-level evaluation of the CircuitVerse netlist and logic.evaluate of the
 * lowered circuit must agree on every input row, or nothing is imported.
 */
export function importScope(
  project: CvProject,
  scopeId: string,
  options: ImportOptions = {},
): ImportResult {
  const scope = project.scopes.find((candidate) => candidate.id === scopeId);
  if (scope === undefined) {
    return rejected(emptyReport({ id: scopeId, name: "" }), [
      error(
        "SCOPE_NOT_FOUND",
        `There is no circuit with id "${scopeId}" in this file. It has ${formatList(project.scopes.map(scopeLabel))}.`,
      ),
    ]);
  }

  const analysis = analyseScope(project, scope);
  const report = scopeReport(analysis);
  if (!analysis.outcome.ok) {
    return rejected(report, analysis.outcome.issues, analysis.notices);
  }
  const { model } = analysis.outcome;
  const testbench = replayScopeTestbench(scope, model);
  const notices = [...analysis.notices, ...testbench.notices];
  report.testbench = testbench.summary;

  const selection = selectOutputs(scope, model, options.outputs);
  if (!selection.ok) return rejected(report, selection.issues, notices);
  const planned = planSelection(
    model,
    selection.outputs,
    selection.countIssues,
  );
  if (!planned.ok) {
    report.nandCount = planned.nandCount;
    return rejected(report, planned.issues, notices);
  }
  const { cone, order, records } = planned.plan;
  report.selectedOutputs = selection.outputs.map((output) => output.index);
  report.nandCount = records.length;
  notices.push(...leftOutNotices(model, cone));

  const circuit = lowered(scope, model, cone, selection.outputs, records);
  report.inputs = cone.inputs.map((input, k) => port(input, k, inputNodeId(k)));
  report.outputs = selection.outputs.map((output, k) =>
    port(output, k, outputNodeId(k)),
  );
  report.provenance = provenanceOf(model, cone, selection.outputs, records);

  const invalid = validate(circuit).filter(
    (issue) => issue.severity === "error",
  );
  if (invalid.length > 0) {
    return rejected(
      report,
      [
        error(
          "CIRCUIT_INVALID",
          `The lowered circuit fails GateQuest's own checks (${invalid.map((issue) => issue.message).join(" ")}). This is an importer bug, so nothing was imported.`,
        ),
      ],
      notices,
    );
  }

  report.truthTable = truthRows(circuit, cone, order, selection.outputs);
  const mismatchedRows = report.truthTable
    .filter(
      (row) => !row.circuitverse.every((bit, i) => bit === row.lowered[i]),
    )
    .map((row) => row.index);
  report.verification = {
    rows: report.truthTable.length,
    equivalent: mismatchedRows.length === 0,
    mismatchedRows,
  };
  if (mismatchedRows.length > 0) {
    return rejected(
      report,
      [
        error(
          "VERIFICATION_FAILED",
          `The NAND version disagrees with the CircuitVerse gates on ${count(mismatchedRows.length, "row")} of ${report.truthTable.length}. This is an importer bug, so nothing was imported.`,
        ),
      ],
      notices,
    );
  }
  report.issues = notices;
  return { ok: true, circuit, report };
}

/**
 * Replays CircuitVerse testbench data, such as one entry of a `*-testdata.json` file, against
 * a scope. Only combinational testbenches can be replayed.
 */
export function replayTestbench(
  project: CvProject,
  scopeId: string,
  testData: unknown,
): TestbenchReplay {
  const scope = project.scopes.find((candidate) => candidate.id === scopeId);
  if (scope === undefined) {
    return {
      ok: false,
      issues: [
        error(
          "SCOPE_NOT_FOUND",
          `There is no circuit with id "${scopeId}" in this file.`,
        ),
      ],
    };
  }
  const analysis = analyseScope(project, scope);
  if (!analysis.outcome.ok)
    return { ok: false, issues: analysis.outcome.issues };
  const parsed = testDataSchema.safeParse(testData);
  if (!parsed.success) {
    return {
      ok: false,
      issues: [
        error(
          "TESTBENCH_INVALID",
          "This isn't CircuitVerse testbench data: it needs a type and groups of labelled input and output columns.",
        ),
      ],
    };
  }
  if (parsed.data.type !== "comb") {
    return {
      ok: false,
      issues: [
        error(
          "TESTBENCH_SEQUENTIAL",
          `This testbench is of type "${parsed.data.type}". Only combinational ("comb") testbenches can be replayed, because the importer has no clock.`,
        ),
      ],
    };
  }
  const outcome = replayTestData(analysis.outcome.model, parsed.data);
  if (!outcome.ok) {
    return {
      ok: false,
      issues: [loopIssue(gatesBySid(analysis.outcome.model, outcome.loop))],
    };
  }
  return outcome;
}

function importableReasons(scope: CvScope, model: ScopeModel): ImportIssue[] {
  if (model.outputs.length === 0) return [noOutputs(scope)];
  const reasons: ImportIssue[] = [];
  for (const output of model.outputs) {
    const planned = planSelection(model, [output], []);
    if (planned.ok) return [];
    for (const issue of planned.issues) {
      if (!reasons.some((reason) => reason.message === issue.message)) {
        reasons.push(issue);
      }
    }
  }
  return reasons;
}

/**
 * Every check on a selection that comes before building the circuit, in the reference
 * importer's order: the input count of the selected cone, the output count, feedback loops,
 * then the size of the lowered circuit.
 */
function planSelection(
  model: ScopeModel,
  outputs: readonly OutputElement[],
  countIssues: readonly ImportIssue[],
): Planned {
  const cone = coneOf(model, outputs);
  const counted = [...checkCone(outputs, cone), ...countIssues];
  if (counted.length > 0) return { ok: false, issues: counted, nandCount: 0 };
  const ordered = orderGates(cone.gates);
  if (!ordered.ok) {
    return { ok: false, issues: [loopIssue(ordered.loop)], nandCount: 0 };
  }
  const records = lowerToNand(
    cone.inputs.map((input) => input.sid),
    outputs,
    ordered.order,
  );
  const parts = cone.inputs.length + outputs.length + records.length;
  if (parts > CIRCUIT_LIMITS.nodes) {
    return {
      ok: false,
      nandCount: records.length,
      issues: [
        error(
          "CIRCUIT_TOO_LARGE",
          `This selection becomes ${count(records.length, "NAND gate")}, ${parts} parts in all, more than the ${CIRCUIT_LIMITS.nodes} the workshop holds. Choose outputs that need fewer gates.`,
        ),
      ],
    };
  }
  return { ok: true, plan: { cone, order: ordered.order, records } };
}

function selectOutputs(
  scope: CvScope,
  model: ScopeModel,
  requested: readonly number[] | undefined,
): Selection {
  const all = model.outputs;
  if (requested === undefined || requested.length === 0) {
    if (all.length === 0) return { ok: false, issues: [noOutputs(scope)] };
    const countIssues =
      all.length > IMPORT_LIMITS.outputs.max
        ? [
            error(
              "CHOOSE_OUTPUTS",
              `Circuit ${scopeLabel(scope)} has ${all.length} outputs. Choose ${IMPORT_LIMITS.outputs.min} or ${IMPORT_LIMITS.outputs.max} of them to import.`,
            ),
          ]
        : [];
    return { ok: true, outputs: [...all], countIssues };
  }

  const issues: ImportIssue[] = [];
  const outputs: OutputElement[] = [];
  for (const [position, index] of requested.entries()) {
    const output = all.find((candidate) => candidate.index === index);
    if (output === undefined) {
      issues.push(
        error(
          "INVALID_OUTPUT_SELECTION",
          all.length === 0
            ? `There is no output ${index}: circuit ${scopeLabel(scope)} has no outputs.`
            : `There is no output ${index} in circuit ${scopeLabel(scope)}; its outputs are numbered 0 to ${all.length - 1}.`,
        ),
      );
    } else if (requested.indexOf(index) !== position) {
      issues.push(
        error(
          "INVALID_OUTPUT_SELECTION",
          `${describe({ type: "Output", ...output })} is selected twice.`,
          { type: "Output", ...output },
        ),
      );
    } else {
      outputs.push(output);
    }
  }
  if (issues.length > 0) return { ok: false, issues };
  const countIssues =
    outputs.length > IMPORT_LIMITS.outputs.max
      ? [
          error(
            "TOO_MANY_OUTPUTS",
            `${outputs.length} outputs are selected. Choose ${IMPORT_LIMITS.outputs.min} or ${IMPORT_LIMITS.outputs.max}.`,
          ),
        ]
      : [];
  return { ok: true, outputs, countIssues };
}

function checkCone(
  outputs: readonly OutputElement[],
  cone: Cone,
): ImportIssue[] {
  const who = formatList(
    outputs.map((output) => describe({ type: "Output", ...output })),
  );
  const verb = outputs.length === 1 ? "depends" : "depend";
  if (cone.inputs.length < IMPORT_LIMITS.inputs.min) {
    return [
      error(
        "NO_INPUTS",
        `${who} ${verb} on no Input, so there is nothing to switch. GateQuest imports circuits with ${IMPORT_LIMITS.inputs.min} to ${IMPORT_LIMITS.inputs.max} inputs.`,
      ),
    ];
  }
  if (cone.inputs.length > IMPORT_LIMITS.inputs.max) {
    const names = formatList(
      cone.inputs.map((input) => describe({ type: "Input", ...input })),
    );
    return [
      error(
        "TOO_MANY_INPUTS",
        `${who} ${verb} on ${cone.inputs.length} inputs (${names}). GateQuest imports circuits with ${IMPORT_LIMITS.inputs.min} to ${IMPORT_LIMITS.inputs.max} inputs.`,
      ),
    ];
  }
  return [];
}

function loopIssue(loop: readonly GateElement[]): ImportIssue {
  const [first] = loop;
  return error(
    "COMBINATIONAL_LOOP",
    `${formatList(loop.map(describe))} feed each other in a loop, which makes a latch or an oscillator rather than combinational logic. Break the loop in CircuitVerse or choose another output.`,
    first,
  );
}

function noOutputs(scope: CvScope): ImportIssue {
  return error(
    "NO_OUTPUTS",
    `Circuit ${scopeLabel(scope)} has no Output elements, so there is nothing to import.`,
  );
}

function leftOutNotices(model: ScopeModel, cone: Cone): ImportIssue[] {
  const notices: ImportIssue[] = [];
  const inputs = model.inputs.filter((input) => !cone.inputs.includes(input));
  if (inputs.length > 0) {
    notices.push(
      notice(
        "UNUSED_INPUTS",
        `Left out ${formatList(inputs.map((input) => describe({ type: "Input", ...input })))} because the selected outputs don't use ${inputs.length === 1 ? "it" : "them"}.`,
      ),
    );
  }
  const gates = model.gates.filter((gate) => !cone.gates.includes(gate));
  if (gates.length > 0) {
    notices.push(
      notice(
        "UNUSED_GATES",
        `Left out ${formatList(gates.map(describe))} because ${gates.length === 1 ? "it doesn't" : "they don't"} feed the selected outputs.`,
      ),
    );
  }
  return notices;
}

function lowered(
  scope: CvScope,
  model: ScopeModel,
  cone: Cone,
  outputs: readonly OutputElement[],
  records: readonly NandRecord[],
): Circuit {
  const inputPorts = cone.inputs.map((input, k) =>
    portNames(input.label, "Input", k),
  );
  const outputPorts = outputs.map((output, k) =>
    portNames(output.label, "Output", k),
  );
  const owners = new Map<string, LayoutOwner>([
    ...model.gates.map((gate): [string, LayoutOwner] => [
      gate.sid,
      { x: gate.x, y: gate.y, kind: "gate" },
    ]),
    ...outputs.map((output, k): [string, LayoutOwner] => [
      output.sid,
      { x: output.x, y: output.y, kind: "output", outputIndex: k },
    ]),
  ]);
  const layout = layoutCircuit({
    inputs: cone.inputs.map((input, k) => ({
      label: inputPorts[k]?.label ?? "",
      x: input.x,
      y: input.y,
    })),
    outputs: outputs.map((output, k) => ({
      label: outputPorts[k]?.label ?? "",
      x: output.x,
      y: output.y,
    })),
    records,
    owners,
  });
  const withPosition = (
    ports: readonly { name: string; label: string }[],
    positions: readonly { x: number; y: number }[],
  ): CircuitPort[] =>
    ports.map((names, k) => ({
      ...names,
      position: positions[k] ?? { x: 0, y: 0 },
    }));

  const title = scope.name.trim() === "" ? `Circuit ${scope.id}` : scope.name;
  return buildCircuit({
    id: `circuitverse-${scope.id}-${outputs.map((output) => output.index).join("-")}`,
    name: `${title} (${outputPorts.map((names) => names.label).join(", ")})`,
    inputs: withPosition(inputPorts, layout.inputs),
    outputs: withPosition(outputPorts, layout.outputs),
    records,
    nandPositions: layout.nands,
  });
}

/** The node label is the CircuitVerse label; the name is its slug, as the editor's own drafts use. */
function portNames(
  label: string | null,
  kind: "Input" | "Output",
  k: number,
): { name: string; label: string } {
  const shown = label?.trim() || `${kind} ${k}`;
  const slug = shown
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return { name: slug || `${kind.toLowerCase()}-${k}`, label: shown };
}

function port(
  element: InputElement | OutputElement,
  k: number,
  nodeId: string,
): ImportedPort {
  return {
    index: k,
    label: element.label,
    cvElementIndex: element.index,
    nodeId,
  };
}

function provenanceOf(
  model: ScopeModel,
  cone: Cone,
  outputs: readonly OutputElement[],
  records: readonly NandRecord[],
): Record<string, NodeProvenance> {
  const owners = new Map<string, NodeProvenance>([
    ...model.gates.map((gate): [string, NodeProvenance] => [
      gate.sid,
      origin(gate.type, gate),
    ]),
    ...model.outputs.map((output): [string, NodeProvenance] => [
      output.sid,
      origin("Output", output),
    ]),
  ]);
  const nandOrigin = (record: NandRecord, j: number): NodeProvenance => {
    const owner = owners.get(record.owner);
    if (owner === undefined) {
      throw new Error(
        `NAND record ${j} belongs to ${record.owner}, which is not in the scope. This is an importer bug.`,
      );
    }
    return { ...owner, step: record.step };
  };
  return Object.fromEntries([
    ...cone.inputs.map((input, k) => [inputNodeId(k), origin("Input", input)]),
    ...records.map((record, j) => [nandNodeId(j), nandOrigin(record, j)]),
    ...outputs.map((output, k) => [outputNodeId(k), origin("Output", output)]),
  ]);
}

function origin(
  cvType: string,
  element: { label: string | null; index: number },
): NodeProvenance {
  return {
    cvType,
    cvLabel: element.label,
    cvElementIndex: element.index,
    step: null,
  };
}

function truthRows(
  circuit: Circuit,
  cone: Cone,
  order: readonly GateElement[],
  outputs: readonly OutputElement[],
): TruthRow[] {
  const width = cone.inputs.length;
  return Array.from({ length: 2 ** width }, (_, index): TruthRow => {
    const inputs = rowBits(index, width);
    const values = evaluateGates(
      order,
      new Map(cone.inputs.map((input, k) => [input.sid, inputs[k] ?? 0])),
    );
    return {
      index,
      inputs,
      circuitverse: outputs.map((output) => values.get(output.source) ?? 0),
      lowered: evaluate(circuit, inputs).outputs,
    };
  });
}

function replayScopeTestbench(
  scope: CvScope,
  model: ScopeModel,
): { summary: TestbenchSummary | null; notices: ImportIssue[] } {
  const saved = scope.data.testbenchData;
  const testData = isJsonObject(saved) ? saved.testData : undefined;
  if (testData === undefined || testData === null) {
    return { summary: null, notices: [] };
  }
  const parsed = testDataSchema.safeParse(testData);
  if (!parsed.success) {
    return {
      summary: null,
      notices: [
        notice(
          "TESTBENCH_SKIPPED",
          "The scope's testbench data couldn't be read, so it wasn't replayed.",
        ),
      ],
    };
  }
  if (parsed.data.type !== "comb") {
    return {
      summary: null,
      notices: [
        notice(
          "TESTBENCH_SKIPPED",
          `The scope's testbench is of type "${parsed.data.type}", and only combinational testbenches can be replayed.`,
        ),
      ],
    };
  }
  const outcome = replayTestData(model, parsed.data);
  if (!outcome.ok) {
    return {
      summary: { rows: 0, passed: 0 },
      notices: [
        notice(
          "TESTBENCH_SKIPPED",
          `The scope's testbench wasn't replayed because ${formatList(outcome.loop)} form a feedback loop.`,
        ),
      ],
    };
  }
  return {
    summary: { rows: outcome.rows, passed: outcome.passed },
    notices: outcome.skipped,
  };
}

function gatesBySid(model: ScopeModel, sids: readonly string[]): GateElement[] {
  return model.gates.filter((gate) => sids.includes(gate.sid));
}

function scopeReport(analysis: ScopeAnalysis): ImportReport {
  return {
    ...emptyReport({ id: analysis.scope.id, name: analysis.scope.name }),
    understood: analysis.understood,
    ignored: analysis.ignored,
    unsupported: analysis.unsupported,
    nets: analysis.nets,
  };
}

function emptyReport(scope: { id: string; name: string }): ImportReport {
  return {
    scope,
    understood: [],
    ignored: [],
    unsupported: [],
    nets: null,
    issues: [],
    inputs: [],
    outputs: [],
    selectedOutputs: [],
    nandCount: 0,
    provenance: {},
    verification: null,
    truthTable: [],
    testbench: null,
  };
}

function rejected(
  report: ImportReport,
  errors: readonly ImportIssue[],
  notices: readonly ImportIssue[] = [],
): ImportResult {
  return { ok: false, report: { ...report, issues: [...errors, ...notices] } };
}
