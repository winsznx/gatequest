export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | JsonObject;

export interface JsonObject {
  [key: string]: JsonValue;
}

/** Narrows a JSON.parse result. Nested values of a parsed document are JSON by construction. */
export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isJsonArray(value: unknown): value is JsonValue[] {
  return Array.isArray(value);
}

const DIGIT_STRING = /^\s*-?\d+\s*$/;

/**
 * Integer coercion as cv_import_check.py's to_int does it: integers, and digit strings with an
 * optional minus sign and surrounding spaces. CircuitVerse's properties panel writes bit widths,
 * input sizes and node indexes as strings ("1", "2"), so a strict number check would reject real
 * files. Booleans and everything else are not integers.
 */
export function readInt(value: JsonValue | undefined): number | undefined {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) ? value : undefined;
  }
  if (typeof value === "string" && DIGIT_STRING.test(value)) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed) ? parsed : undefined;
  }
  return undefined;
}

/**
 * CircuitVerse canvases span a few thousand units. Coordinates are held to this range so a
 * crafted value such as 1e308 can't overflow the layout's arithmetic into NaN or lose the
 * precision that keeps imported parts on the grid and apart.
 */
export const COORDINATE_LIMIT = 1_000_000;

/** A finite coordinate, accepting numeric strings and held to ±COORDINATE_LIMIT; anything else reads as 0. */
export function readCoordinate(value: JsonValue | undefined): number {
  const parsed = typeof value === "string" ? Number(value) : value;
  if (typeof parsed !== "number" || !Number.isFinite(parsed)) return 0;
  return Math.min(COORDINATE_LIMIT, Math.max(-COORDINATE_LIMIT, parsed));
}

/** A label as CircuitVerse shows it; empty or missing labels are null. */
export function readLabel(value: JsonValue | undefined): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * Short rendering of a JSON value for messages. Lists and objects are named, never
 * serialised: a file can nest them deeper than JSON.stringify can recurse.
 */
export function showValue(value: JsonValue | undefined): string {
  if (value === undefined) return "missing";
  if (isJsonArray(value)) return "a list";
  if (isJsonObject(value)) return "an object";
  const text = JSON.stringify(value);
  return text.length > 40 ? `${text.slice(0, 37)}...` : text;
}
