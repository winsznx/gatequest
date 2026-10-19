import {
  describeElement,
  GATE_INPUTS,
  GATE_OPS,
  type GateOp,
  type GateType,
  isGateType,
  NODE_TYPE,
  type Treatment,
  treatmentOf,
  unsupportedReason,
} from "./elements";
import {
  isJsonArray,
  isJsonObject,
  type JsonValue,
  readInt,
  showValue,
} from "./json";
import {
  type CvRecord,
  type CvRecordGroup,
  constructorParamsOf,
  customDataOf,
  pinsOf,
  portValueOf,
  readScopeRecords,
} from "./legacy";
import { buildNets, type Nets, netSources } from "./nets";
import type {
  Bit,
  CvProject,
  CvScope,
  ElementCount,
  ElementGroup,
  ImportIssue,
  ImportIssueCode,
  PortSummary,
  UnsupportedElement,
} from "./report";
import { compareCodeUnits, count, formatList } from "./text";

interface Placement {
  /** Stable element id within the scope, such as "AndGate[0]". */
  sid: string;
  index: number;
  label: string | null;
  x: number;
  y: number;
}

export interface InputElement extends Placement {
  node: number;
  /** The toggle value saved with the file, used for testbench inputs a group leaves unset. */
  state: Bit;
}

export interface OutputElement extends Placement {
  node: number;
  /** sid of the Input or gate that drives this output. */
  source: string;
}

export interface GateElement extends Placement {
  type: GateType;
  op: GateOp;
  inputNodes: number[];
  outputNode: number;
  /** sid of the Input or gate driving each input pin, in pin order. */
  sources: string[];
}

/** A fully resolved scope: every supported element with exactly one driver per input pin. */
export interface ScopeModel {
  inputs: InputElement[];
  outputs: OutputElement[];
  gates: GateElement[];
}

export interface ScopeAnalysis {
  scope: CvScope;
  elements: ElementCount[];
  understood: ElementGroup[];
  ignored: ElementGroup[];
  unsupported: UnsupportedElement[];
  inputPorts: PortSummary[];
  outputPorts: PortSummary[];
  /** Nets in the scope's wiring; null when analysis stopped before the wiring was read. */
  nets: number | null;
  notices: ImportIssue[];
  outcome:
    | { ok: true; model: ScopeModel }
    | { ok: false; issues: ImportIssue[] };
}

type ElementRef = Pick<CvRecord, "type" | "index" | "label">;
type Read<T> = { ok: true; value: T } | { ok: false; issue: ImportIssue };
type Checked<T> = { ok: true; value: T } | { ok: false; issues: ImportIssue[] };

interface NodeTable {
  types: number[];
  bitWidths: (JsonValue | undefined)[];
  connections: number[][];
}

interface PinClaims {
  /** Claimed node index to the pin that claimed it first, as "AndGate[0].inp[1]". */
  claimed: Map<number, string>;
  duplicates: ImportIssue[];
  issues: ImportIssue[];
}

interface ReadElements {
  inputs: InputElement[];
  outputs: Omit<OutputElement, "source">[];
  gates: Omit<GateElement, "sources">[];
  /** Driving pins in file order, which is also the order contention messages list them in. */
  drivers: { sid: string; node: number }[];
  records: Map<string, CvRecord>;
  issues: ImportIssue[];
}

/**
 * The scope-wide half of cv_import_check.py's importer, in its order: claim pins, refuse
 * unsupported elements, refuse shared pin nodes, read the node table, read each supported
 * element, then resolve one driver per pin. Each stage reports every problem it finds and
 * the first failing stage ends the analysis, so follow-on errors never hide the cause.
 */
export function analyseScope(
  project: CvProject,
  scope: CvScope,
): ScopeAnalysis {
  const { groups, ignoredKeys } = readScopeRecords(scope);
  const labelled = groups.map(
    ({ type, records }): ElementGroup => ({
      type,
      count: records.length,
      labels: records.flatMap((record) =>
        record.label === null ? [] : [record.label],
      ),
    }),
  );
  const treated = (treatment: Treatment): ElementGroup[] =>
    labelled.filter((group) => treatmentOf(group.type) === treatment);
  const unsupported = treated("unsupported").toSorted((a, b) =>
    compareCodeUnits(a.type, b.type),
  );
  const ignored = treated("ignored");
  const base = {
    scope,
    elements: labelled.map(({ type, count }) => ({ type, count })),
    understood: treated("supported"),
    ignored,
    unsupported,
    inputPorts: portSummaries(groups, "Input"),
    outputPorts: portSummaries(groups, "Output"),
    notices: [...ignoredKeyNotices(ignoredKeys), ...annotationNotices(ignored)],
  };
  const stop = (
    issues: ImportIssue[],
    nets: number | null = null,
  ): ScopeAnalysis => ({ ...base, nets, outcome: { ok: false, issues } });

  const allNodes = scope.data.allNodes;
  if (!isJsonArray(allNodes)) {
    return stop([
      error(
        "MISSING_NODES",
        `Circuit ${scopeLabel(scope)} has no "allNodes" list, so its wiring can't be read.`,
      ),
    ]);
  }

  const claims = claimPins(groups, allNodes.length);
  if (claims.issues.length > 0) return stop(claims.issues);
  if (unsupported.length > 0) {
    return stop(
      unsupported.map((entry) => unsupportedIssue(project, groups, entry)),
    );
  }
  if (claims.duplicates.length > 0) return stop(claims.duplicates);

  const table = readNodeTable(allNodes, claims.claimed);
  if (!table.ok) return stop(table.issues);
  const nets = buildNets(
    table.value.types,
    table.value.connections,
    new Set(claims.claimed.keys()),
  );

  const read = readElements(groups, table.value);
  if (read.issues.length > 0) return stop(read.issues, nets.count);
  const resolved = resolveSources(read, nets);
  if (!resolved.ok) return stop(resolved.issues, nets.count);

  const dropped =
    nets.dropped.length === 0
      ? []
      : [
          notice(
            "DROPPED_NODES",
            `Dropped ${count(nets.dropped.length, "pin node")} that no element owns, as CircuitVerse does when it loads the file.`,
          ),
        ];
  return {
    ...base,
    notices: [...base.notices, ...dropped],
    nets: nets.count,
    outcome: { ok: true, model: resolved.value },
  };
}

/** `"Half-adder"`, or `#98622262167` for a scope without a name. */
export function scopeLabel(scope: CvScope): string {
  return scope.name.trim() === "" ? `#${scope.id}` : `"${scope.name}"`;
}

export function error(
  code: ImportIssueCode,
  message: string,
  element?: ElementRef,
): ImportIssue {
  return issue("error", code, message, element);
}

export function notice(
  code: ImportIssueCode,
  message: string,
  element?: ElementRef,
): ImportIssue {
  return issue("notice", code, message, element);
}

export function describe(element: ElementRef): string {
  return describeElement(element.type, element.index, element.label);
}

function issue(
  severity: ImportIssue["severity"],
  code: ImportIssueCode,
  message: string,
  element?: ElementRef,
): ImportIssue {
  if (element === undefined) return { code, severity, message };
  return {
    code,
    severity,
    message,
    elementType: element.type,
    elementLabel: element.label,
    elementIndex: element.index,
  };
}

/** Every pin's node index must be an integer inside allNodes; -1 means "no saved node" and claims nothing. */
function claimPins(
  groups: readonly CvRecordGroup[],
  nodeCount: number,
): PinClaims {
  const claims: PinClaims = { claimed: new Map(), duplicates: [], issues: [] };
  for (const { records } of groups) {
    for (const record of records) {
      for (const { port, value } of pinsOf(record)) {
        const where = `${record.sid}.${port}`;
        const node = readInt(value);
        // CircuitVerse keeps a fresh, unconnected pin node for -1, so nothing is claimed.
        if (node === -1) continue;
        if (node === undefined) {
          claims.issues.push(
            error(
              "INVALID_NUMBER",
              `${where} should be a node index but is ${showValue(value)}.`,
              record,
            ),
          );
          continue;
        }
        if (node < 0 || node >= nodeCount) {
          claims.issues.push(
            error(
              "NODE_OUT_OF_RANGE",
              `${where} points to node ${node}, but allNodes has only ${count(nodeCount, "entry", "entries")}.`,
              record,
            ),
          );
          continue;
        }
        const owner = claims.claimed.get(node);
        if (owner === undefined) {
          claims.claimed.set(node, where);
          continue;
        }
        claims.duplicates.push(
          error(
            "DUPLICATE_NODE_CLAIM",
            `Node ${node} is claimed by both ${owner} and ${where}. Each pin needs its own node, so these elements would be wired together by accident.`,
            record,
          ),
        );
      }
    }
  }
  return claims;
}

function readNodeTable(
  allNodes: readonly JsonValue[],
  claimed: ReadonlyMap<number, string>,
): Checked<NodeTable> {
  const issues: ImportIssue[] = [];
  const types: number[] = [];
  const bitWidths: (JsonValue | undefined)[] = [];
  for (const [node, entry] of allNodes.entries()) {
    if (!isJsonObject(entry)) {
      issues.push(
        error("MALFORMED_NODE", `allNodes[${node}] isn't a node object.`),
      );
      continue;
    }
    const type = readInt(entry.type);
    if (type === undefined) {
      issues.push(
        error(
          "INVALID_NUMBER",
          `allNodes[${node}].type should be 0, 1 or 2 but is ${showValue(entry.type)}.`,
        ),
      );
      continue;
    }
    types[node] = type;
    bitWidths[node] = entry.bitWidth;
  }
  if (issues.length > 0) return { ok: false, issues };

  // Only kept nodes are wired, so only their connections are read, as in CircuitVerse's loader.
  const connections: number[][] = allNodes.map(() => []);
  for (const [node, entry] of allNodes.entries()) {
    const kept = types[node] === NODE_TYPE.intermediate || claimed.has(node);
    const links = isJsonObject(entry) ? entry.connections : undefined;
    if (!kept || links === undefined) continue;
    if (!isJsonArray(links)) {
      issues.push(
        error(
          "MALFORMED_NODE",
          `allNodes[${node}].connections should be a list of node indexes but is ${showValue(links)}.`,
        ),
      );
      continue;
    }
    for (const raw of links) {
      const other = readInt(raw);
      if (other === undefined) {
        issues.push(
          error(
            "INVALID_NUMBER",
            `allNodes[${node}].connections holds ${showValue(raw)}, which isn't a node index.`,
          ),
        );
      } else if (other < 0 || other >= allNodes.length) {
        issues.push(
          error(
            "NODE_OUT_OF_RANGE",
            `allNodes[${node}] connects to node ${other}, which doesn't exist (allNodes has ${count(allNodes.length, "entry", "entries")}).`,
          ),
        );
      } else {
        connections[node]?.push(other);
      }
    }
  }
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, value: { types, bitWidths, connections } };
}

function readElements(
  groups: readonly CvRecordGroup[],
  table: NodeTable,
): ReadElements {
  const read: ReadElements = {
    inputs: [],
    outputs: [],
    gates: [],
    drivers: [],
    records: new Map(),
    issues: [],
  };
  for (const { type, records } of groups) {
    if (treatmentOf(type) !== "supported") continue;
    for (const record of records) {
      read.records.set(record.sid, record);
      if (type === "Input") {
        const input = readInput(record, table);
        if (!input.ok) read.issues.push(input.issue);
        else {
          read.inputs.push(input.value);
          read.drivers.push({ sid: record.sid, node: input.value.node });
        }
      } else if (type === "Output") {
        const output = readOutput(record, table);
        if (!output.ok) read.issues.push(output.issue);
        else read.outputs.push(output.value);
      } else if (isGateType(type)) {
        const gate = readGate(record, type, table);
        if (!gate.ok) read.issues.push(gate.issue);
        else {
          read.gates.push(gate.value);
          read.drivers.push({ sid: record.sid, node: gate.value.outputNode });
        }
      }
    }
  }
  return read;
}

function readInput(record: CvRecord, table: NodeTable): Read<InputElement> {
  const width = readBitWidth(record, 1);
  if (!width.ok) return width;
  const node = readPin(record, "output1", "output", NODE_TYPE.output, table);
  if (!node.ok) return node;
  const values = customDataOf(record)?.values;
  const saved = isJsonObject(values) ? values.state : undefined;
  const state = saved === undefined ? 0 : readInt(saved);
  if (state === undefined) {
    return failed(
      "INVALID_NUMBER",
      `${describe(record)} has a saved state of ${showValue(saved)}, which isn't a number.`,
      record,
    );
  }
  return {
    ok: true,
    value: {
      ...placement(record),
      node: node.value,
      // A 1-bit Input toggles between 0 and 1; gates only ever see the low bit.
      state: Math.abs(state % 2) === 1 ? 1 : 0,
    },
  };
}

function readOutput(
  record: CvRecord,
  table: NodeTable,
): Read<Omit<OutputElement, "source">> {
  const width = readBitWidth(record, 1);
  if (!width.ok) return width;
  const node = readPin(record, "inp1", "input", NODE_TYPE.input, table);
  if (!node.ok) return node;
  return { ok: true, value: { ...placement(record), node: node.value } };
}

/**
 * NotGate saves `[direction, bitWidth]`; the other gates save `[direction, inputSize, bitWidth]`
 * with one `inp` node per input.
 */
function readGate(
  record: CvRecord,
  type: GateType,
  table: NodeTable,
): Read<Omit<GateElement, "sources">> {
  const single = type === "NotGate";
  const size = single ? undefined : readParam(record, 1, "input count");
  if (size !== undefined && !size.ok) return size;
  const width = readParam(record, single ? 1 : 2, "bit width");
  if (!width.ok) return width;

  const inputNodes: number[] = [];
  if (size === undefined) {
    const node = readPin(record, "inp1", "input", NODE_TYPE.input, table);
    if (!node.ok) return node;
    inputNodes.push(node.value);
  } else {
    const raw = portValueOf(record, "inp");
    if (!isJsonArray(raw)) {
      return failed(
        "MALFORMED_ELEMENT",
        `${describe(record)} has no list of input pins (customData.nodes.inp), so it can't be read.`,
        record,
      );
    }
    const inRange =
      size.value >= GATE_INPUTS.min && size.value <= GATE_INPUTS.max;
    if (raw.length !== size.value || !inRange) {
      return failed(
        "GATE_INPUT_COUNT",
        raw.length === size.value
          ? `${describe(record)} has ${size.value} inputs; CircuitVerse gates have ${GATE_INPUTS.min} to ${GATE_INPUTS.max}.`
          : `${describe(record)} says it has ${count(size.value, "input")} but saves ${count(raw.length, "input pin")}.`,
        record,
      );
    }
    for (const [k, value] of raw.entries()) {
      const node = readPinValue(
        record,
        `input ${k + 1}`,
        value,
        NODE_TYPE.input,
        table,
      );
      if (!node.ok) return node;
      inputNodes.push(node.value);
    }
  }
  if (width.value !== 1) return multiBit(record, width.value);

  const outputNode = readPin(
    record,
    "output1",
    "output",
    NODE_TYPE.output,
    table,
  );
  if (!outputNode.ok) return outputNode;
  return {
    ok: true,
    value: {
      ...placement(record),
      type,
      op: GATE_OPS[type],
      inputNodes,
      outputNode: outputNode.value,
    },
  };
}

function readBitWidth(record: CvRecord, param: number): Read<number> {
  const width = readParam(record, param, "bit width");
  if (!width.ok) return width;
  return width.value === 1 ? width : multiBit(record, width.value);
}

function multiBit<T>(record: CvRecord, width: number): Read<T> {
  return failed(
    "MULTI_BIT",
    `${describe(record)} is ${width} bits wide. GateQuest imports 1-bit signals only, not buses.`,
    record,
  );
}

function readParam(
  record: CvRecord,
  param: number,
  what: string,
): Read<number> {
  if (customDataOf(record) === undefined) {
    return failed(
      "MALFORMED_ELEMENT",
      `${describe(record)} has no customData, so it can't be read.`,
      record,
    );
  }
  const raw = constructorParamsOf(record)?.[param];
  if (raw === undefined) {
    return failed(
      "MALFORMED_ELEMENT",
      `${describe(record)} has no ${what} (constructorParamaters[${param}]), so it can't be read.`,
      record,
    );
  }
  const value = readInt(raw);
  if (value === undefined) {
    return failed(
      "INVALID_NUMBER",
      `${describe(record)} has a ${what} of ${showValue(raw)}, which isn't a whole number.`,
      record,
    );
  }
  return { ok: true, value };
}

function readPin(
  record: CvRecord,
  port: string,
  pinName: string,
  wantType: number,
  table: NodeTable,
): Read<number> {
  const raw = portValueOf(record, port);
  if (raw === undefined) {
    return failed(
      "MALFORMED_ELEMENT",
      `${describe(record)} has no ${pinName} pin (customData.nodes.${port}), so it can't be read.`,
      record,
    );
  }
  return readPinValue(record, pinName, raw, wantType, table);
}

function readPinValue(
  record: CvRecord,
  pinName: string,
  raw: JsonValue,
  wantType: number,
  table: NodeTable,
): Read<number> {
  const node = readInt(raw);
  if (node === undefined) {
    return failed(
      "INVALID_NUMBER",
      `${describe(record)} ${pinName} should be a node index but is ${showValue(raw)}.`,
      record,
    );
  }
  if (node < 0) {
    return failed(
      "UNCONNECTED_PIN",
      `${describe(record)} ${pinName} has no saved node (index ${node}), so the pin is unconnected. Wire it in CircuitVerse and export again.`,
      record,
    );
  }
  const type = table.types[node];
  if (type !== wantType) {
    return failed(
      "PIN_TYPE_MISMATCH",
      `${describe(record)} ${pinName} uses node ${node} of type ${type ?? "unknown"}, but this pin needs a type ${wantType} node.`,
      record,
    );
  }
  const width = readInt(table.bitWidths[node]);
  if (width === undefined) {
    return failed(
      "INVALID_NUMBER",
      `${describe(record)} ${pinName} uses node ${node}, whose bit width is ${showValue(table.bitWidths[node])}.`,
      record,
    );
  }
  if (width !== 1) {
    return failed(
      "MULTI_BIT",
      `${describe(record)} ${pinName} carries ${width} bits. GateQuest imports 1-bit signals only, not buses.`,
      record,
    );
  }
  return { ok: true, value: node };
}

function resolveSources(read: ReadElements, nets: Nets): Checked<ScopeModel> {
  const sourceOf = netSources(nets, read.drivers);
  const issues: ImportIssue[] = [];
  const contended = new Set<number>();
  const driverName = (sid: string): string => {
    const record = read.records.get(sid);
    return record === undefined ? sid : describe(record);
  };
  const resolve = (
    element: ElementRef,
    pinName: string,
    node: number,
  ): string | undefined => {
    const source = sourceOf(node);
    if (source.kind === "driven") return source.driver;
    if (source.kind === "floating") {
      issues.push(
        error(
          "FLOATING_INPUT",
          `${describe(element)} ${pinName} isn't driven by anything (a floating input), so CircuitVerse leaves its value undefined. Wire it in CircuitVerse and export again.`,
          element,
        ),
      );
    } else if (!contended.has(nets.find(node))) {
      contended.add(nets.find(node));
      issues.push(
        error(
          "CONTENTION",
          `${formatList(source.drivers.map(driverName))} drive the same wire into ${describe(element)} ${pinName}. CircuitVerse reports this as contention. Keep one driver per wire and export again.`,
          element,
        ),
      );
    }
    return undefined;
  };

  const gates: GateElement[] = [];
  for (const gate of read.gates) {
    const element = { type: gate.type, index: gate.index, label: gate.label };
    const sources = gate.inputNodes.flatMap((node, k) => {
      const pinName = gate.inputNodes.length === 1 ? "input" : `input ${k + 1}`;
      const source = resolve(element, pinName, node);
      return source === undefined ? [] : [source];
    });
    gates.push({ ...gate, sources });
  }
  const outputs: OutputElement[] = [];
  for (const output of read.outputs) {
    const element = {
      type: "Output",
      index: output.index,
      label: output.label,
    };
    const source = resolve(element, "input", output.node);
    if (source !== undefined) outputs.push({ ...output, source });
  }
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, value: { inputs: read.inputs, outputs, gates } };
}

function unsupportedIssue(
  project: CvProject,
  groups: readonly CvRecordGroup[],
  entry: UnsupportedElement,
): ImportIssue {
  const labels =
    entry.labels.length === 0
      ? ""
      : ` (${formatList(entry.labels.map((label) => `"${label}"`))})`;
  const children =
    entry.type === "SubCircuit" ? childScopeLabels(project, groups) : [];
  const reason =
    children.length === 0
      ? unsupportedReason(entry.type)
      : `subcircuits aren't flattened, so import ${formatList(children)} on its own`;
  return {
    code: "UNSUPPORTED_ELEMENT",
    severity: "error",
    message: `${entry.type} x${entry.count}${labels}: ${reason}.`,
    elementType: entry.type,
    elementLabel: entry.labels[0] ?? null,
  };
}

/** The scopes the SubCircuit records point at, so the message can say what to import instead. */
function childScopeLabels(
  project: CvProject,
  groups: readonly CvRecordGroup[],
): string[] {
  const records = groups.find((group) => group.type === "SubCircuit")?.records;
  const labels = new Set<string>();
  for (const record of records ?? []) {
    const id = record.data?.id;
    const child = project.scopes.find((scope) => scope.id === String(id));
    if (child !== undefined) labels.add(scopeLabel(child));
  }
  return [...labels];
}

function portSummaries(
  groups: readonly CvRecordGroup[],
  type: "Input" | "Output",
): PortSummary[] {
  const records = groups.find((group) => group.type === type)?.records ?? [];
  return records.map((record) => ({
    index: record.index,
    label: record.label,
    bitWidth: readInt(constructorParamsOf(record)?.[1]) ?? null,
  }));
}

function ignoredKeyNotices(keys: readonly string[]): ImportIssue[] {
  if (keys.length === 0) return [];
  const quoted = formatList(keys.map((key) => `"${key}"`));
  return [
    notice(
      "IGNORED_KEY",
      keys.length === 1
        ? `Ignored scope key ${quoted} because it isn't an element list.`
        : `Ignored scope keys ${quoted} because they aren't element lists.`,
    ),
  ];
}

function annotationNotices(ignored: readonly ElementCount[]): ImportIssue[] {
  if (ignored.length === 0) return [];
  const listed = formatList(
    ignored.map((entry) => `${entry.type} x${entry.count}`),
  );
  return [
    notice(
      "ANNOTATIONS_IGNORED",
      `Ignored ${listed}: annotations carry no logic.`,
    ),
  ];
}

function placement(record: CvRecord): Placement {
  return {
    sid: record.sid,
    index: record.index,
    label: record.label,
    x: record.x,
    y: record.y,
  };
}

function failed<T>(
  code: ImportIssueCode,
  message: string,
  record: CvRecord,
): Read<T> {
  return { ok: false, issue: error(code, message, record) };
}
