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
  type EditorMerges,
  editorMerges,
  type Point,
  type WiringContact,
} from "./geometry";
import { capIssues, issueLog } from "./issue-log";
import {
  isJsonArray,
  isJsonObject,
  type JsonValue,
  readCoordinate,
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
import { buildNets, type Nets } from "./nets";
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

/** A resolved logic cone: every element in it reads cleanly and every pin it reads has one driver. */
export interface ScopeModel {
  inputs: InputElement[];
  outputs: OutputElement[];
  gates: GateElement[];
}

/** An Input or Output record as a selection or a testbench names it, readable or not. */
export interface PortRecord {
  sid: string;
  index: number;
  label: string | null;
  /** Why the record can't be used, or null when it reads cleanly. */
  fault: ImportIssue | null;
}

export type ConeResult =
  | { ok: true; model: ScopeModel }
  | { ok: false; issues: ImportIssue[] };

/**
 * The wiring of a scope that loads. Problems in one element or wire only block the outputs
 * whose logic cone reaches them, so a file with a broken corner still imports elsewhere.
 */
export interface ScopeWiring {
  /** Every Input record in file order. */
  inputs: readonly PortRecord[];
  /** Every Output record in file order. */
  outputs: readonly PortRecord[];
  /** Every gate record in file order, readable or not. */
  gates: readonly PortRecord[];
  /** Resolves the logic cone of these Output records (sids), or says what stops it. */
  cone(outputSids: readonly string[]): ConeResult;
  /** Problems in parts of the scope a resolved cone leaves out, as notices. */
  outsideNotices(model: ScopeModel): ImportIssue[];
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
    | { ok: true; wiring: ScopeWiring }
    | { ok: false; issues: ImportIssue[] };
}

type ElementRef = Pick<CvRecord, "type" | "index" | "label">;

/** A problem with one element, and the pin node it is about when it is about one. */
interface Fault {
  issue: ImportIssue;
  node: number | null;
}

type Read<T> = { ok: true; value: T } | { ok: false; fault: Fault };
type Checked<T> = { ok: true; value: T } | { ok: false; issues: ImportIssue[] };

interface NodeTable {
  types: number[];
  bitWidths: (JsonValue | undefined)[];
  connections: number[][];
  /** Saved x and y of each node: offsets from the owner for pins, canvas positions otherwise. */
  offsets: Point[];
}

/** One claimed pin: the element that owns the node and the port it saved it under. */
interface Claim {
  sid: string;
  port: string;
}

interface PinClaims {
  claimed: Map<number, Claim>;
  duplicates: ImportIssue[];
  issues: ImportIssue[];
}

/** Every supported element, read on its own; a broken one becomes a fault, not a stop. */
interface ReadElements {
  inputs: Map<string, InputElement>;
  outputs: Map<string, Omit<OutputElement, "source">>;
  gates: Map<string, Omit<GateElement, "sources">>;
  faults: Map<string, Fault>;
  records: Map<string, CvRecord>;
  /** Position of each supported record in file order, for stable issue order. */
  order: Map<string, number>;
}

type NetDriver =
  | { kind: "driven"; driver: string }
  | { kind: "floating" }
  | { kind: "contention"; drivers: readonly string[] }
  /** A record that could drive this net doesn't read cleanly. */
  | { kind: "faulty"; sids: readonly string[] };

/**
 * The scope-wide half of cv_import_check.py's importer, in its order: claim pins, refuse
 * unsupported elements, refuse shared pin nodes and read the node table, any of which stops
 * the scope because CircuitVerse can't load it either. Elements are then read one by one,
 * and wiring is resolved only where a selection's logic cone needs it.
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
  ): ScopeAnalysis => ({
    ...base,
    nets,
    outcome: { ok: false, issues: capIssues(issues) },
  });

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

  const table = readNodeTable(allNodes);
  if (!table.ok) return stop(table.issues);
  const claimedNodes = new Set(claims.claimed.keys());
  const nets = buildNets(
    table.value.types,
    table.value.connections,
    claimedNodes,
  );
  const read = readElements(groups, table.value);
  const merges = editorMerges(
    absolutePositions(table.value, claims.claimed, read.records, nets),
    table.value.connections,
    nets,
  );

  return {
    ...base,
    notices: [...base.notices, ...loaderNotices(nets)],
    nets: nets.count,
    outcome: {
      ok: true,
      wiring: wiringOf(groups, read, claims.claimed, nets, merges),
    },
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
  const claimed = new Map<number, Claim>();
  const duplicates = issueLog();
  const issues = issueLog();
  for (const { records } of groups) {
    for (const record of records) {
      for (const { port, value } of pinsOf(record)) {
        const where = `${record.sid}.${port}`;
        const node = readInt(value);
        // CircuitVerse keeps a fresh, unconnected pin node for -1, so nothing is claimed.
        if (node === -1) continue;
        if (node === undefined) {
          issues.push(
            error(
              "INVALID_NUMBER",
              `${where} should be a node index but is ${showValue(value)}.`,
              record,
            ),
          );
          continue;
        }
        if (node < 0 || node >= nodeCount) {
          issues.push(
            error(
              "NODE_OUT_OF_RANGE",
              `${where} points to node ${node}, but allNodes has only ${count(nodeCount, "entry", "entries")}.`,
              record,
            ),
          );
          continue;
        }
        const owner = claimed.get(node);
        if (owner === undefined) {
          claimed.set(node, { sid: record.sid, port });
          continue;
        }
        duplicates.push(
          error(
            "DUPLICATE_NODE_CLAIM",
            `Node ${node} is claimed by both ${owner.sid}.${owner.port} and ${where}. Each pin needs its own node, so these elements would be wired together by accident.`,
            record,
          ),
        );
      }
    }
  }
  return { claimed, duplicates: duplicates.list(), issues: issues.list() };
}

/**
 * Node types must be the numbers 0, 1 or 2: CircuitVerse compares them with === and switch,
 * so a type saved as "1" neither drives nor reads, and removeBugNodes deletes it. Every
 * node's connections are read, because the loader wires all of them before deleting any.
 */
function readNodeTable(allNodes: readonly JsonValue[]): Checked<NodeTable> {
  const issues = issueLog();
  const types: number[] = [];
  const bitWidths: (JsonValue | undefined)[] = [];
  const offsets: Point[] = [];
  for (const [node, entry] of allNodes.entries()) {
    if (!isJsonObject(entry)) {
      issues.push(
        error("MALFORMED_NODE", `allNodes[${node}] isn't a node object.`),
      );
      continue;
    }
    const type = entry.type;
    if (type !== 0 && type !== 1 && type !== 2) {
      issues.push(
        error(
          "INVALID_NUMBER",
          `allNodes[${node}].type should be the number 0, 1 or 2 but is ${showValue(type)}.`,
        ),
      );
      continue;
    }
    types[node] = type;
    bitWidths[node] = entry.bitWidth;
    offsets[node] = {
      x: readCoordinate(entry.x),
      y: readCoordinate(entry.y),
    };
  }
  if (issues.size > 0) return { ok: false, issues: issues.list() };

  const connections: number[][] = allNodes.map(() => []);
  for (const [node, entry] of allNodes.entries()) {
    const links = isJsonObject(entry) ? entry.connections : undefined;
    if (links === undefined) continue;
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
  if (issues.size > 0) return { ok: false, issues: issues.list() };
  return { ok: true, value: { types, bitWidths, connections, offsets } };
}

function readElements(
  groups: readonly CvRecordGroup[],
  table: NodeTable,
): ReadElements {
  const read: ReadElements = {
    inputs: new Map(),
    outputs: new Map(),
    gates: new Map(),
    faults: new Map(),
    records: new Map(),
    order: new Map(),
  };
  for (const { type, records } of groups) {
    if (treatmentOf(type) !== "supported") continue;
    for (const record of records) {
      read.records.set(record.sid, record);
      read.order.set(record.sid, read.order.size);
      if (type === "Input") {
        const input = readInput(record, table);
        if (input.ok) read.inputs.set(record.sid, input.value);
        else read.faults.set(record.sid, input.fault);
      } else if (type === "Output") {
        const output = readOutput(record, table);
        if (output.ok) read.outputs.set(record.sid, output.value);
        else read.faults.set(record.sid, output.fault);
      } else if (isGateType(type)) {
        const gate = readGate(record, type, table);
        if (gate.ok) read.gates.set(record.sid, gate.value);
        else read.faults.set(record.sid, gate.fault);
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

/**
 * What each element's constructor uses when its saved constructorParamaters stop early or
 * are missing: CircuitVerse's loader spreads `constructorParamaters || []` into the
 * constructor, so JavaScript's default parameters fill the gap (AndGate.js, Input.js).
 */
function constructorDefault(type: string, param: number): number | undefined {
  if (param === 1) return isGateType(type) && type !== "NotGate" ? 2 : 1;
  if (param === 2 && isGateType(type) && type !== "NotGate") return 1;
  return undefined;
}

function readParam(
  record: CvRecord,
  param: number,
  what: string,
): Read<number> {
  const customData = customDataOf(record);
  if (customData === undefined) {
    return failed(
      "MALFORMED_ELEMENT",
      `${describe(record)} has no customData, so it can't be read.`,
      record,
    );
  }
  const params = customData.constructorParamaters;
  // `params || []` in CircuitVerse: a falsy value is no list; anything else that isn't one can't be spread.
  if (params && !isJsonArray(params)) {
    return failed(
      "MALFORMED_ELEMENT",
      `${describe(record)} saves its constructorParamaters as ${showValue(params)}, not a list, so it can't be read.`,
      record,
    );
  }
  const raw = isJsonArray(params) ? params[param] : undefined;
  const value =
    raw === undefined ? constructorDefault(record.type, param) : readInt(raw);
  if (raw === undefined && value === undefined) {
    return failed(
      "MALFORMED_ELEMENT",
      `${describe(record)} has no ${what} (constructorParamaters[${param}]), so it can't be read.`,
      record,
    );
  }
  if (value === undefined) {
    return failed(
      "INVALID_NUMBER",
      `${describe(record)} has ${withArticle(what)} of ${showValue(raw)}, which isn't a whole number.`,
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
      node,
    );
  }
  // A node saved without a bit width takes its parent's, and the loader's parent is the 1-bit scope root.
  const saved = table.bitWidths[node];
  const width = saved === undefined || saved === null ? 1 : readInt(saved);
  if (width === undefined) {
    return failed(
      "INVALID_NUMBER",
      `${describe(record)} ${pinName} uses node ${node}, whose bit width is ${showValue(saved)}.`,
      record,
      node,
    );
  }
  if (width !== 1) {
    return failed(
      "MULTI_BIT",
      `${describe(record)} ${pinName} carries ${width} bits. GateQuest imports 1-bit signals only, not buses.`,
      record,
      node,
    );
  }
  return { ok: true, value: node };
}

/**
 * Absolute canvas positions, as CircuitVerse's editor computes them: a pin saves its offset
 * from its element, rotated by the element's direction (node.js rotate, after fixDirection);
 * a wire node, or a stray pin the loader kept, saves its own position.
 */
function absolutePositions(
  table: NodeTable,
  claimed: ReadonlyMap<number, Claim>,
  records: ReadonlyMap<string, CvRecord>,
  nets: Nets,
): (Point | null)[] {
  return table.offsets.map((offset, node) => {
    if (!nets.survives(node)) return null;
    const claim = claimed.get(node);
    const owner = claim === undefined ? undefined : records.get(claim.sid);
    if (owner === undefined) return offset;
    const turned = rotate(offset, directionOf(owner));
    return { x: owner.x + turned.x, y: owner.y + turned.y };
  });
}

const FIXED_DIRECTION: Readonly<Record<string, string>> = {
  right: "LEFT",
  left: "RIGHT",
  down: "UP",
  up: "DOWN",
};

function directionOf(record: CvRecord): string {
  const [saved] = constructorParamsOf(record) ?? [];
  const raw =
    typeof saved === "string"
      ? saved
      : typeof record.data?.direction === "string"
        ? record.data.direction
        : "RIGHT";
  return FIXED_DIRECTION[raw] ?? raw;
}

function rotate(point: Point, direction: string): Point {
  switch (direction) {
    case "LEFT":
      return { x: -point.x, y: point.y };
    case "DOWN":
      return { x: point.y, y: point.x };
    case "UP":
      return { x: point.y, y: -point.x };
    default:
      return point;
  }
}

/** The wiring of a scope that loaded, with each problem kept on the element it belongs to. */
function wiringOf(
  groups: readonly CvRecordGroup[],
  read: ReadElements,
  claimed: ReadonlyMap<number, Claim>,
  nets: Nets,
  merges: EditorMerges,
): ScopeWiring {
  const portRecords = (filter: (record: CvRecord) => boolean): PortRecord[] =>
    groups
      .flatMap((group) => group.records)
      .filter(filter)
      .map((record) => ({
        sid: record.sid,
        index: record.index,
        label: record.label,
        fault: read.faults.get(record.sid)?.issue ?? null,
      }));
  const inputs = portRecords((record) => record.type === "Input");
  const outputs = portRecords((record) => record.type === "Output");
  const gates = portRecords((record) => isGateType(record.type));

  /** Gates and Inputs whose output pin sits on each net, read or not, in file order. */
  const drivers = new Map<number, string[]>();
  for (const [node, claim] of [...claimed].toSorted(
    ([, a], [, b]) =>
      (read.order.get(a.sid) ?? 0) - (read.order.get(b.sid) ?? 0),
  )) {
    if (claim.port !== "output1" || !read.records.has(claim.sid)) continue;
    const root = nets.find(node);
    const list = drivers.get(root);
    if (list === undefined) drivers.set(root, [claim.sid]);
    else list.push(claim.sid);
  }
  const driverOf = (node: number): NetDriver => {
    const found = drivers.get(nets.find(node)) ?? [];
    const faulty = found.filter((sid) => read.faults.has(sid));
    if (faulty.length > 0) return { kind: "faulty", sids: faulty };
    const [only] = found;
    if (only === undefined) return { kind: "floating" };
    return found.length === 1
      ? { kind: "driven", driver: only }
      : { kind: "contention", drivers: found };
  };
  const nameOf = (sid: string): string => {
    const record = read.records.get(sid);
    return record === undefined ? sid : describe(record);
  };
  const recordRef = (sid: string): ElementRef =>
    read.records.get(sid) ?? { type: sid, index: 0, label: null };

  /** Resolves one element's input pins; problems go to `report` with the reader's sid. */
  const resolvePins = (
    sid: string,
    pins: readonly { name: string; node: number }[],
    report: (problem: PinProblem) => void,
  ): string[] =>
    pins.flatMap(({ name, node }) => {
      const source = driverOf(node);
      if (source.kind === "driven") return [source.driver];
      report({ reader: sid, pin: name, node, source });
      return [];
    });

  const pinsOfGate = (gate: Omit<GateElement, "sources">) =>
    gate.inputNodes.map((node, k) => ({
      name: gate.inputNodes.length === 1 ? "input" : `input ${k + 1}`,
      node,
    }));

  const problemIssue = (problem: PinProblem): ImportIssue | null => {
    const element = recordRef(problem.reader);
    const { source } = problem;
    if (source.kind === "floating") {
      return error(
        "FLOATING_INPUT",
        `${describe(element)} ${problem.pin} isn't driven by anything (a floating input), so CircuitVerse leaves its value undefined. Wire it in CircuitVerse and export again.`,
        element,
      );
    }
    if (source.kind === "contention") {
      return error(
        "CONTENTION",
        `${formatList(source.drivers.map(nameOf))} drive the same wire into ${describe(element)} ${problem.pin}. CircuitVerse reports this as contention. Keep one driver per wire and export again.`,
        element,
      );
    }
    return null;
  };

  const cone = (outputSids: readonly string[]): ConeResult => {
    const faulted = new Set<string>();
    const problems: PinProblem[] = [];
    const coneNets = new Set<number>();
    const reached = new Set<string>();
    const resolvedGates = new Map<string, GateElement>();
    const resolvedOutputs: OutputElement[] = [];
    const pending: string[] = [];
    const report = (problem: PinProblem): void => {
      problems.push(problem);
      if (problem.source.kind === "faulty") {
        for (const sid of problem.source.sids) faulted.add(sid);
      }
    };
    const follow = (sources: readonly string[]): void => {
      pending.push(...sources);
    };

    for (const sid of outputSids) {
      if (read.faults.has(sid)) {
        faulted.add(sid);
        continue;
      }
      const output = read.outputs.get(sid);
      if (output === undefined) continue;
      coneNets.add(nets.find(output.node));
      const [source] = resolvePins(
        sid,
        [{ name: "input", node: output.node }],
        report,
      );
      if (source === undefined) continue;
      resolvedOutputs.push({ ...output, source });
      follow([source]);
    }
    for (let sid = pending.pop(); sid !== undefined; sid = pending.pop()) {
      if (reached.has(sid)) continue;
      reached.add(sid);
      const input = read.inputs.get(sid);
      if (input !== undefined) {
        coneNets.add(nets.find(input.node));
        continue;
      }
      const gate = read.gates.get(sid);
      if (gate === undefined) continue;
      coneNets.add(nets.find(gate.outputNode));
      for (const node of gate.inputNodes) coneNets.add(nets.find(node));
      const sources = resolvePins(sid, pinsOfGate(gate), report);
      resolvedGates.set(sid, { ...gate, sources });
      follow(sources);
    }
    // A broken pin sitting on a net the cone uses changes that net, whoever owns the pin.
    for (const [sid, fault] of read.faults) {
      if (fault.node !== null && coneNets.has(nets.find(fault.node))) {
        faulted.add(sid);
      }
    }

    const issues = [
      ...[...faulted]
        .toSorted((a, b) => (read.order.get(a) ?? 0) - (read.order.get(b) ?? 0))
        .flatMap((sid) => read.faults.get(sid)?.issue ?? []),
      ...wiringIssues(problems),
      ...ambiguousWiring(coneNets),
    ];
    if (issues.length > 0) return { ok: false, issues: capIssues(issues) };
    const inFileOrder = <T extends { sid: string }>(items: Iterable<T>): T[] =>
      [...items].toSorted(
        (a, b) => (read.order.get(a.sid) ?? 0) - (read.order.get(b.sid) ?? 0),
      );
    return {
      ok: true,
      model: {
        inputs: inFileOrder(
          [...read.inputs.values()].filter((input) => reached.has(input.sid)),
        ),
        outputs: resolvedOutputs,
        gates: inFileOrder(resolvedGates.values()),
      },
    };
  };

  /** Floating and contended pins in file order, gates before outputs; one contention per net. */
  const wiringIssues = (problems: readonly PinProblem[]): ImportIssue[] => {
    const key = (problem: PinProblem): number => {
      const isOutput = read.outputs.has(problem.reader);
      return (
        (isOutput ? read.order.size : 0) + (read.order.get(problem.reader) ?? 0)
      );
    };
    const contended = new Set<number>();
    return problems
      .map((problem, position) => ({ problem, position }))
      .toSorted(
        (a, b) => key(a.problem) - key(b.problem) || a.position - b.position,
      )
      .flatMap(({ problem }) => {
        if (problem.source.kind === "contention") {
          const root = nets.find(problem.node);
          if (contended.has(root)) return [];
          contended.add(root);
        }
        return problemIssue(problem) ?? [];
      });
  };

  const ambiguousWiring = (coneNets: ReadonlySet<number>): ImportIssue[] => {
    const seen = new Set<WiringContact>();
    const issues: ImportIssue[] = [];
    for (const net of coneNets) {
      const contact = merges.contactFor(net);
      if (contact === undefined || seen.has(contact)) continue;
      seen.add(contact);
      issues.push(contactIssue(contact));
    }
    return issues;
  };

  const describeNode = (node: number): string => {
    const claim = claimed.get(node);
    const record =
      claim === undefined ? undefined : read.records.get(claim.sid);
    if (claim === undefined || record === undefined) {
      return nets.strays.includes(node)
        ? `A pin node no element owns (allNodes[${node}])`
        : `A wire bend (allNodes[${node}])`;
    }
    return `${describe(record)} ${portName(claim.port)}`;
  };
  const contactIssue = (contact: WiringContact): ImportIssue => {
    const where = `(${contact.x}, ${contact.y})`;
    const first = describeNode(contact.node);
    const consequence =
      "CircuitVerse's editor joins them when it opens the file, so it wouldn't run the wiring this file saves. Move them apart in CircuitVerse and export again.";
    return error(
      "AMBIGUOUS_WIRING",
      contact.kind === "coincide"
        ? `${first} and ${lowerFirst(describeNode(contact.other))} sit at the same point ${where} but are saved on different wires. ${consequence}`
        : `${first} sits on a wire of another net at ${where}. ${consequence}`,
    );
  };

  const outsideNotices = (model: ScopeModel): ImportIssue[] => {
    const inside = new Set<string>([
      ...model.inputs.map((input) => input.sid),
      ...model.gates.map((gate) => gate.sid),
      ...model.outputs.map((output) => output.sid),
    ]);
    const problems: PinProblem[] = [];
    const report = (problem: PinProblem): void => {
      if (problem.source.kind !== "faulty") problems.push(problem);
    };
    for (const gate of read.gates.values()) {
      if (!inside.has(gate.sid))
        resolvePins(gate.sid, pinsOfGate(gate), report);
    }
    for (const output of read.outputs.values()) {
      if (!inside.has(output.sid)) {
        resolvePins(output.sid, [{ name: "input", node: output.node }], report);
      }
    }
    const faults = [...read.faults]
      .filter(([sid]) => !inside.has(sid))
      .toSorted(
        ([a], [b]) => (read.order.get(a) ?? 0) - (read.order.get(b) ?? 0),
      )
      .map(([, fault]) => fault.issue);
    return capIssues(
      [...faults, ...wiringIssues(problems)].map(
        (problem): ImportIssue => ({
          ...problem,
          severity: "notice",
          message: `Not part of the selected outputs, so it was left out: ${problem.message}`,
        }),
      ),
    );
  };

  return { inputs, outputs, gates, cone, outsideNotices };
}

interface PinProblem {
  /** sid of the element whose input pin it is. */
  reader: string;
  pin: string;
  node: number;
  source: Exclude<NetDriver, { kind: "driven" }>;
}

/** "output", "input", "input 2": a saved port name as the messages say it. */
function portName(port: string): string {
  if (port === "output1") return "output";
  if (port === "inp1") return "input";
  const indexed = /^inp\[(\d+)\]$/.exec(port);
  return indexed ? `input ${Number(indexed[1]) + 1}` : port;
}

function lowerFirst(text: string): string {
  return /^A [a-z]/.test(text) ? `a${text.slice(1)}` : text;
}

/** "an input count", "a bit width". */
function withArticle(noun: string): string {
  return /^[aeiou]/i.test(noun) ? `an ${noun}` : `a ${noun}`;
}

/** What the loader's cleanup did to pin nodes no element owns, said as CircuitVerse does it. */
function loaderNotices(nets: Nets): ImportIssue[] {
  const notices: ImportIssue[] = [];
  if (nets.dropped.length > 0) {
    notices.push(
      notice(
        "DROPPED_NODES",
        `Dropped ${count(nets.dropped.length, "pin node")} that no element owns, as CircuitVerse does when it loads the file.`,
      ),
    );
  }
  for (const node of nets.strays) {
    notices.push(
      notice(
        "STRAY_NODE_KEPT",
        `Kept allNodes[${node}], a pin node no element owns, with its wires. CircuitVerse's loader skips the first node after it deletes one, so this node stays and still joins the wires it touches.`,
      ),
    );
  }
  return notices;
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
  return records.map((record) => {
    const saved = constructorParamsOf(record)?.[1];
    return {
      index: record.index,
      label: record.label,
      bitWidth: saved === undefined ? 1 : (readInt(saved) ?? null),
    };
  });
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
  node: number | null = null,
): Read<T> {
  return { ok: false, fault: { issue: error(code, message, record), node } };
}
