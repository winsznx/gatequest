import { layoutOf, parseJsonText } from "./detect";
import {
  isJsonArray,
  isJsonObject,
  type JsonObject,
  type JsonValue,
  readCoordinate,
  readLabel,
} from "./json";
import type { CvLayout, CvScope, ParseErrorCode, ParseResult } from "./report";

/** Real projects reach about 8 MB (CircuitVerse's Editor's Picks); this bound only stops a stray huge file from freezing the page. */
export const MAX_FILE_BYTES = 32 * 1024 * 1024;

/**
 * Scope keys that are not element arrays (`backUp()` in CircuitVerse's backupCircuit.js).
 * Every other array-valued key is one element type, named by its CircuitVerse class.
 */
export const SCOPE_META_KEYS: ReadonlySet<string> = new Set([
  "layout",
  "verilogMetadata",
  "allNodes",
  "testbenchData",
  "id",
  "name",
  "restrictedCircuitElementsUsed",
  "nodes",
]);

/** One element record of a scope, addressed as `Type[index]` the way the scope arrays store it. */
export interface CvRecord {
  readonly type: string;
  readonly index: number;
  /** Stable element id within the scope, such as "AndGate[0]". */
  readonly sid: string;
  readonly label: string | null;
  readonly x: number;
  readonly y: number;
  /** The record object; null when the array entry is not an object. */
  readonly data: JsonObject | null;
}

export interface CvRecordGroup {
  readonly type: string;
  readonly records: readonly CvRecord[];
}

export interface ScopeRecords {
  /** Element arrays in file order; empty arrays are left out, as CircuitVerse omits them when saving. */
  readonly groups: readonly CvRecordGroup[];
  /** Keys that are neither scope metadata nor arrays, which the importer skips. */
  readonly ignoredKeys: readonly string[];
}

/** A pin of an element record: the port name as CircuitVerse saves it and the raw node index. */
export interface CvPin {
  /** "output1", "inp[1]", or for SubCircuit "inputNodes[0]". */
  readonly port: string;
  readonly value: JsonValue;
}

/**
 * Reads a dropped `.cv` file. Only the legacy saved-project layout is imported; scope
 * contents are checked later, per scope, so one broken scope does not hide the others.
 */
export function parseCvFile(input: string | Uint8Array): ParseResult {
  const size =
    typeof input === "string" ? utf8ByteLength(input) : input.byteLength;
  if (size > MAX_FILE_BYTES) {
    const megabytes = (size / (1024 * 1024)).toFixed(1);
    return failure(
      "unknown",
      "FILE_TOO_LARGE",
      `This file is ${megabytes} MB. The importer reads files up to ${MAX_FILE_BYTES / (1024 * 1024)} MB, and CircuitVerse projects are usually far smaller.`,
    );
  }
  const text = typeof input === "string" ? input : decodeUtf8(input);
  if (text === undefined) {
    return failure(
      "unknown",
      "NOT_TEXT",
      "This file isn't UTF-8 text, so it isn't a CircuitVerse .cv file. A .cv file is plain JSON.",
    );
  }
  const parsed = parseJsonText(text);
  if (!parsed.ok) {
    return failure(
      "unknown",
      "NOT_JSON",
      `This file isn't valid JSON (${parsed.message}). A CircuitVerse .cv file is plain JSON text.`,
    );
  }
  const layout = layoutOf(parsed.value);
  if (layout === "canonical-v1") {
    return failure(
      layout,
      "CANONICAL_NOT_SUPPORTED",
      'This .cv file uses CircuitVerse\'s Canonical v1 layout ("formatVersion": "v1"), which only the Vue v1 simulator\'s Export dialog writes. GateQuest reads the classic saved-project layout for now. Export the project from the classic CircuitVerse simulator to get a classic .cv file.',
    );
  }
  if (layout !== "legacy" || !isJsonObject(parsed.value)) {
    return failure(
      "unknown",
      "UNKNOWN_LAYOUT",
      'This JSON isn\'t a CircuitVerse project. It has neither a "scopes" list (classic saved project) nor "formatVersion": "v1" with "circuits" (Canonical v1).',
    );
  }
  return readLegacyProject(parsed.value);
}

/**
 * Tolerates what real files lack or mistype: missing projectId, orderedTabs, verilogMetadata
 * or restrictedCircuitElementsUsed, timePeriod as a string, and scope ids as numbers while
 * orderedTabs holds strings. Only `scopes` is required, as in CircuitVerse's own loader.
 */
function readLegacyProject(document: JsonObject): ParseResult {
  const entries = isJsonArray(document.scopes) ? document.scopes : [];
  if (entries.length === 0) {
    return failure(
      "legacy",
      "INVALID_PROJECT",
      'This project has no circuits: its "scopes" list is empty.',
    );
  }
  const objects: JsonObject[] = [];
  for (const [position, entry] of entries.entries()) {
    if (!isJsonObject(entry)) {
      return failure(
        "legacy",
        "INVALID_PROJECT",
        `Circuit ${position + 1} of ${entries.length} in "scopes" isn't an object, so the project can't be read.`,
      );
    }
    objects.push(entry);
  }
  const ids = uniqueScopeIds(objects.map((entry) => readScopeId(entry.id)));
  const scopes = objects.map(
    (entry, position): CvScope => ({
      id: ids[position] ?? `scope-${position + 1}`,
      name: typeof entry.name === "string" ? entry.name : "",
      data: entry,
    }),
  );
  return {
    ok: true,
    layout: "legacy",
    project: {
      layout: "legacy",
      name: typeof document.name === "string" ? document.name : null,
      focussedCircuit: readScopeId(document.focussedCircuit) ?? null,
      scopes,
    },
  };
}

export function readScopeRecords(scope: CvScope): ScopeRecords {
  const groups: CvRecordGroup[] = [];
  const ignoredKeys: string[] = [];
  for (const [key, value] of Object.entries(scope.data)) {
    if (SCOPE_META_KEYS.has(key)) continue;
    if (!isJsonArray(value)) {
      ignoredKeys.push(key);
      continue;
    }
    if (value.length === 0) continue;
    groups.push({
      type: key,
      records: value.map((entry, index) => toRecord(key, index, entry)),
    });
  }
  return { groups, ignoredKeys };
}

/**
 * Pins in save order. Every element except SubCircuit lists them in `customData.nodes`
 * (a node index or an array of them); SubCircuit saves `inputNodes` and `outputNodes`
 * and has no customData at all.
 */
export function pinsOf(record: CvRecord): CvPin[] {
  const { data } = record;
  if (data === null) return [];
  if (record.type === "SubCircuit") {
    return [
      ...indexedPins("inputNodes", data.inputNodes),
      ...indexedPins("outputNodes", data.outputNodes),
    ];
  }
  const nodes = customDataOf(record)?.nodes;
  if (!isJsonObject(nodes)) return [];
  return Object.entries(nodes).flatMap(([port, value]) =>
    isJsonArray(value) ? indexedPins(port, value) : [{ port, value }],
  );
}

export function customDataOf(record: CvRecord): JsonObject | undefined {
  const customData = record.data?.customData;
  return isJsonObject(customData) ? customData : undefined;
}

/** `customData.constructorParamaters`, spelled as CircuitVerse spells it everywhere. */
export function constructorParamsOf(record: CvRecord): JsonValue[] | undefined {
  const params = customDataOf(record)?.constructorParamaters;
  return isJsonArray(params) ? params : undefined;
}

/** The raw value saved for one port in `customData.nodes`. */
export function portValueOf(
  record: CvRecord,
  port: string,
): JsonValue | undefined {
  const nodes = customDataOf(record)?.nodes;
  return isJsonObject(nodes) ? nodes[port] : undefined;
}

function toRecord(type: string, index: number, entry: JsonValue): CvRecord {
  const data = isJsonObject(entry) ? entry : null;
  return {
    type,
    index,
    sid: `${type}[${index}]`,
    label: readLabel(data?.label),
    x: readCoordinate(data?.x),
    y: readCoordinate(data?.y),
    data,
  };
}

function indexedPins(port: string, value: JsonValue | undefined): CvPin[] {
  if (!isJsonArray(value)) return [];
  return value.map((entry, k) => ({ port: `${port}[${k}]`, value: entry }));
}

function readScopeId(value: JsonValue | undefined): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string" && value.trim() !== "") return value.trim();
  return undefined;
}

/**
 * Every scope needs its own id, because importScope finds a scope by id. The first scope
 * that saves an id keeps it. A repeated id, or a missing one, becomes "scope-<position>",
 * with a further suffix when even that is taken.
 */
function uniqueScopeIds(saved: readonly (string | undefined)[]): string[] {
  const taken = new Set<string>();
  const ids = saved.map((id) => {
    if (id === undefined || taken.has(id)) return undefined;
    taken.add(id);
    return id;
  });
  return ids.map((id, position) => {
    if (id !== undefined) return id;
    const base = `scope-${position + 1}`;
    let candidate = base;
    for (let suffix = 2; taken.has(candidate); suffix += 1) {
      candidate = `${base}-${suffix}`;
    }
    taken.add(candidate);
    return candidate;
  });
}

/**
 * The size the file has as UTF-8 bytes, which is what MAX_FILE_BYTES counts, without
 * encoding a copy of it. A string's length counts UTF-16 code units, up to three times
 * fewer than its bytes.
 */
function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit <= 0xdbff && isLowSurrogate(text, i + 1)) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

function isLowSurrogate(text: string, index: number): boolean {
  const unit = text.charCodeAt(index);
  return unit >= 0xdc00 && unit <= 0xdfff;
}

function decodeUtf8(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    if (error instanceof TypeError) return undefined;
    throw error;
  }
}

function failure(
  layout: CvLayout,
  code: ParseErrorCode,
  message: string,
): ParseResult {
  return { ok: false, layout, code, message };
}
