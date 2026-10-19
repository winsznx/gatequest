import { isJsonArray, isJsonObject } from "./json";
import type { CvLayout } from "./report";

const BYTE_ORDER_MARK = 0xfeff;

/**
 * Detects the layout by content, never by file name: both layouts use the `.cv`
 * extension. Canonical v1 wins when a document somehow carries both markers, the
 * same order the format report's importer checks them in.
 */
export function detectLayout(text: string): CvLayout {
  const parsed = parseJsonText(text);
  return parsed.ok ? layoutOf(parsed.value) : "unknown";
}

export function layoutOf(document: unknown): CvLayout {
  if (!isJsonObject(document)) return "unknown";
  if (document.formatVersion === "v1" && isJsonObject(document.circuits)) {
    return "canonical-v1";
  }
  if (isJsonArray(document.scopes)) return "legacy";
  return "unknown";
}

/**
 * CircuitVerse writes UTF-8 without a byte order mark, but an editor that re-saved the
 * file may have added one, and JSON.parse rejects it.
 */
export function parseJsonText(
  text: string,
): { ok: true; value: unknown } | { ok: false; message: string } {
  const body = text.charCodeAt(0) === BYTE_ORDER_MARK ? text.slice(1) : text;
  try {
    return { ok: true, value: JSON.parse(body) };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, message: detail };
  }
}
