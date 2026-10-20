import type {
  Circuit,
  CircuitNode,
  ModuleBinding,
  Point,
  Wire,
} from "@gatequest/logic";
import { CIRCUIT_LIMITS } from "@gatequest/logic";
import type { Address, Bit } from "@gatequest/tapeout";

/**
 * Guest drafts and the hand-off from the importer. Everything read back from browser
 * storage is checked field by field before it reaches the editor, and every storage
 * call is guarded: private windows and blocked site data throw on access.
 */

export const DRAFT_KEY_PREFIX = "gatequest:draft:";
/** Written by the import page: { circuit, origin: { kind: "cv-import", fileName, scopeName } }. */
export const FREE_CIRCUIT_KEY = "gatequest:free-circuit";

const DRAFT_FORMAT = "gatequest-draft/1";
export const EXPORT_FORMAT = "gatequest-circuit/1";

/** Far above any board the editor can build; a longer list is not a draft. */
const MAX_WIRES = 4 * CIRCUIT_LIMITS.nodes;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const DECIMAL_ID = /^[1-9][0-9]*$/;

export type KeyValueStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function draftKey(missionId: string): string {
  return `${DRAFT_KEY_PREFIX}${missionId}`;
}

/** The browser's storage, or null when this page may not use it. */
export function browserStore(kind: "local" | "session"): KeyValueStore | null {
  if (typeof window === "undefined") return null;
  try {
    return kind === "local" ? window.localStorage : window.sessionStorage;
  } catch {
    // Sandboxed frames and blocked site data throw on access; the page then works without storage.
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isCount(value: unknown, min: number, max: number): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
  );
}

function parsePoint(value: unknown): Point | null {
  if (!isRecord(value)) return null;
  const { x, y } = value;
  if (typeof x !== "number" || typeof y !== "number") return null;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

function parseStrings(value: unknown, length: number): string[] | null {
  if (!Array.isArray(value) || value.length !== length) return null;
  return value.every(isString) ? [...value] : null;
}

function parseTruthTable(
  value: unknown,
  nIn: number,
  nOut: number,
): Bit[][] | null {
  if (!Array.isArray(value) || value.length !== 2 ** nIn) return null;
  const rows: Bit[][] = [];
  for (const row of value) {
    if (!Array.isArray(row) || row.length !== nOut) return null;
    const bits: Bit[] = [];
    for (const bit of row) {
      if (bit !== 0 && bit !== 1) return null;
      bits.push(bit);
    }
    rows.push(bits);
  }
  return rows;
}

function isAddress(value: unknown): value is Address {
  return isString(value) && ADDRESS.test(value);
}

function parseModule(value: unknown): ModuleBinding | null {
  if (!isRecord(value)) return null;
  const { chainId, cpu, circuitId, nIn, nOut, label } = value;
  if (typeof chainId !== "number" || !Number.isInteger(chainId)) return null;
  if (!isAddress(cpu)) return null;
  if (!isString(circuitId) || !DECIMAL_ID.test(circuitId)) return null;
  if (!isCount(nIn, 0, CIRCUIT_LIMITS.moduleInputs)) return null;
  if (!isCount(nOut, 1, CIRCUIT_LIMITS.outputs)) return null;
  if (!isString(label)) return null;
  const inputNames = parseStrings(value.inputNames, nIn);
  const outputNames = parseStrings(value.outputNames, nOut);
  if (inputNames === null || outputNames === null) return null;
  const binding: ModuleBinding = {
    chainId,
    cpu,
    circuitId,
    nIn,
    nOut,
    label,
    inputNames,
    outputNames,
  };
  if (value.truthTable === undefined) return binding;
  const truthTable = parseTruthTable(value.truthTable, nIn, nOut);
  return truthTable === null ? null : { ...binding, truthTable };
}

function parseNode(value: unknown): CircuitNode | null {
  if (!isRecord(value)) return null;
  const { id, kind } = value;
  const position = parsePoint(value.position);
  if (!isString(id) || id === "" || position === null) return null;
  switch (kind) {
    case "INPUT":
    case "OUTPUT": {
      const { name, label, index } = value;
      if (!isString(name) || !isString(label)) return null;
      if (!isCount(index, 0, CIRCUIT_LIMITS.nodes)) return null;
      return { id, kind, name, label, index, position };
    }
    case "NAND":
      return { id, kind, position };
    case "MODULE": {
      const module = parseModule(value.module);
      return module === null ? null : { id, kind, module, position };
    }
    default:
      return null;
  }
}

function parsePinRef(value: unknown): Wire["from"] | null {
  if (!isRecord(value)) return null;
  const { node, pin } = value;
  return isString(node) && isString(pin) ? { node, pin } : null;
}

function parseWire(value: unknown): Wire | null {
  if (!isRecord(value) || !isString(value.id) || value.id === "") return null;
  const from = parsePinRef(value.from);
  const to = parsePinRef(value.to);
  return from && to ? { id: value.id, from, to } : null;
}

function unique(ids: readonly string[]): boolean {
  return new Set(ids).size === ids.length;
}

/**
 * A Circuit when `value` has exactly its shape and stays within the editor's limits,
 * otherwise null. Wiring mistakes are fine (a draft is unfinished by nature); only
 * data the editor could not hold is refused.
 */
export function parseCircuit(value: unknown): Circuit | null {
  if (!isRecord(value) || value.schemaVersion !== 1) return null;
  const { id, name, nodes: rawNodes, wires: rawWires } = value;
  if (!isString(id) || !isString(name)) return null;
  if (!Array.isArray(rawNodes) || rawNodes.length > CIRCUIT_LIMITS.nodes) {
    return null;
  }
  if (!Array.isArray(rawWires) || rawWires.length > MAX_WIRES) return null;
  const nodes: CircuitNode[] = [];
  for (const raw of rawNodes) {
    const node = parseNode(raw);
    if (node === null) return null;
    nodes.push(node);
  }
  const wires: Wire[] = [];
  for (const raw of rawWires) {
    const wire = parseWire(raw);
    if (wire === null) return null;
    wires.push(wire);
  }
  if (!unique(nodes.map((node) => node.id))) return null;
  if (!unique(wires.map((wire) => wire.id))) return null;
  return { schemaVersion: 1, id, name, nodes, wires };
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    // Not JSON at all; callers treat it like any other unreadable value.
    return undefined;
  }
}

export interface MissionDraftRules {
  /** The mission's starter board: its terminals must all be present and unchanged. */
  starter: Circuit;
  /** Whether the mission's tray holds NAND gates. */
  nand: boolean;
  /** The published modules the mission's tray holds, as the curated registry pins them. */
  modules: readonly ModuleBinding[];
}

function moduleIdentity(module: ModuleBinding): string {
  return `${module.chainId}:${module.cpu.toLowerCase()}/${module.circuitId}`;
}

/** Same kind, and for a terminal the same pin index, as the mission's starter node. */
function sameTerminal(terminal: CircuitNode, node: CircuitNode): boolean {
  if (terminal.kind === "INPUT" || terminal.kind === "OUTPUT") {
    return node.kind === terminal.kind && node.index === terminal.index;
  }
  return node.kind === terminal.kind;
}

/**
 * A stored draft as this mission can use it, or null. The starter's terminals keep their
 * mission names, only parts from the mission's tray are allowed, and every module is
 * rebound to the pinned registry entry, so a cached truth table can never come from storage.
 */
export function normalizeMissionDraft(
  circuit: Circuit,
  rules: MissionDraftRules,
): Circuit | null {
  const starter = new Map(rules.starter.nodes.map((node) => [node.id, node]));
  const tray = new Map(
    rules.modules.map((module) => [moduleIdentity(module), module]),
  );
  const present = new Set(circuit.nodes.map((node) => node.id));
  if ([...starter.keys()].some((id) => !present.has(id))) return null;

  const nodes: CircuitNode[] = [];
  for (const node of circuit.nodes) {
    const terminal = starter.get(node.id);
    if (terminal !== undefined) {
      if (!sameTerminal(terminal, node)) return null;
      nodes.push({ ...structuredClone(terminal), position: node.position });
      continue;
    }
    if (node.kind === "NAND") {
      if (!rules.nand) return null;
      nodes.push(node);
      continue;
    }
    if (node.kind === "MODULE") {
      const pinned = tray.get(moduleIdentity(node.module));
      if (pinned === undefined) return null;
      nodes.push({ ...node, module: structuredClone(pinned) });
      continue;
    }
    return null;
  }

  return {
    schemaVersion: 1,
    id: rules.starter.id,
    name: rules.starter.name,
    nodes,
    wires: circuit.wires,
  };
}

export type DraftLoad =
  | { status: "none" }
  | { status: "loaded"; circuit: Circuit }
  /** Something is stored under the key but this mission cannot use it. */
  | { status: "unreadable" }
  /** The browser refused access to storage. */
  | { status: "blocked" };

export function loadDraft(
  store: KeyValueStore | null,
  missionId: string,
  normalize: (circuit: Circuit) => Circuit | null,
): DraftLoad {
  if (store === null) return { status: "blocked" };
  let raw: string | null;
  try {
    raw = store.getItem(draftKey(missionId));
  } catch {
    // Storage can exist and still refuse reads (blocked site data).
    return { status: "blocked" };
  }
  if (raw === null) return { status: "none" };
  const stored = parseJson(raw);
  if (!isRecord(stored) || stored.format !== DRAFT_FORMAT) {
    return { status: "unreadable" };
  }
  const circuit = parseCircuit(stored.circuit);
  const usable = circuit === null ? null : normalize(circuit);
  return usable === null
    ? { status: "unreadable" }
    : { status: "loaded", circuit: usable };
}

/** Whether anything is stored under the mission's draft key, readable or not. */
export function storedDraftExists(
  store: KeyValueStore | null,
  missionId: string,
): boolean {
  if (store === null) return false;
  try {
    return store.getItem(draftKey(missionId)) !== null;
  } catch {
    // Blocked site data refuses reads; there is then no draft to open.
    return false;
  }
}

/** Writes the draft, or removes it when the board is back to `starter`. False when the browser refuses. */
export function saveDraft(
  store: KeyValueStore | null,
  missionId: string,
  circuit: Circuit,
  isStarter: boolean,
): boolean {
  if (store === null) return false;
  try {
    if (isStarter) {
      store.removeItem(draftKey(missionId));
    } else {
      store.setItem(
        draftKey(missionId),
        JSON.stringify({ format: DRAFT_FORMAT, circuit }),
      );
    }
    return true;
  } catch {
    // Quota exceeded or storage blocked after load; the board keeps working unsaved.
    return false;
  }
}

/** Whether this browser lets the page write and remove a value. */
export function canStore(store: KeyValueStore | null): boolean {
  if (store === null) return false;
  const probe = `${DRAFT_KEY_PREFIX}probe`;
  try {
    store.setItem(probe, "1");
    store.removeItem(probe);
    return true;
  } catch {
    // Safari's private mode and blocked site data throw on write.
    return false;
  }
}

export interface FreeCircuitOrigin {
  kind: "cv-import";
  fileName: string;
  scopeName: string;
}

export interface FreeCircuit {
  circuit: Circuit;
  origin: FreeCircuitOrigin;
}

export type FreeCircuitLoad =
  | { status: "none" }
  | { status: "loaded"; free: FreeCircuit }
  | { status: "unreadable" };

function terminalCount(circuit: Circuit, kind: "INPUT" | "OUTPUT"): number {
  return circuit.nodes.filter((node) => node.kind === kind).length;
}

/**
 * The importer's hand-off. The importer only writes NAND circuits, and free play holds
 * no more terminals than the editor allows, so anything else is refused rather than
 * shown under the importer's name.
 */
export function parseFreeCircuit(raw: string | null): FreeCircuitLoad {
  if (raw === null) return { status: "none" };
  const stored = parseJson(raw);
  if (!isRecord(stored) || !isRecord(stored.origin)) {
    return { status: "unreadable" };
  }
  const { kind, fileName, scopeName } = stored.origin;
  if (kind !== "cv-import" || !isString(fileName) || !isString(scopeName)) {
    return { status: "unreadable" };
  }
  const circuit = parseCircuit(stored.circuit);
  if (circuit === null) return { status: "unreadable" };
  const inputs = terminalCount(circuit, "INPUT");
  const outputs = terminalCount(circuit, "OUTPUT");
  if (
    circuit.nodes.some((node) => node.kind === "MODULE") ||
    !isCount(inputs, 1, CIRCUIT_LIMITS.inputs) ||
    !isCount(outputs, 1, CIRCUIT_LIMITS.outputs)
  ) {
    return { status: "unreadable" };
  }
  return {
    status: "loaded",
    free: { circuit, origin: { kind, fileName, scopeName } },
  };
}

export function readFreeCircuitRaw(store: KeyValueStore | null): string | null {
  if (store === null) return null;
  try {
    return store.getItem(FREE_CIRCUIT_KEY);
  } catch {
    // Reads can be refused even when the storage object exists.
    return null;
  }
}

export interface ExportFile {
  fileName: string;
  contents: string;
}

/** A GateQuest circuit file. It says in its own text that it is not a CircuitVerse file. */
export function exportFile(
  name: string,
  circuit: Circuit,
  exportedAt: Date,
): ExportFile {
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "circuit";
  return {
    fileName: `gatequest-${slug}.json`,
    contents: `${JSON.stringify(
      {
        format: EXPORT_FORMAT,
        about:
          "A GateQuest circuit: NAND gates and published TapeOut modules, saved from the GateQuest workshop. It is not a CircuitVerse .cv file, and CircuitVerse cannot open it.",
        name,
        exportedAt: exportedAt.toISOString(),
        circuit,
      },
      null,
      2,
    )}\n`,
  };
}
