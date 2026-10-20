import { createTapeoutReader, type TapeoutReader } from "@gatequest/tapeout";

/**
 * Per-attempt timeout for browser reads. Measured comparisons take 0.3 to 1.3 s
 * (outliers near 1.7 s), so 5 s leaves room for a slow node before failing over.
 */
const BROWSER_TIMEOUT_MS = 5_000;

let reader: TapeoutReader | null = null;

/** One reader per tab, so the chain-id check and circuitInfo cache are shared. */
export function getReader(): TapeoutReader {
  reader ??= createTapeoutReader({ timeoutMs: BROWSER_TIMEOUT_MS });
  return reader;
}
