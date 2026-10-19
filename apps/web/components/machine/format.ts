import type { Address } from "@gatequest/tapeout";
import { truncateMiddle } from "@/components/ui/format-hex";

// A fixed locale keeps server and client output identical during hydration.
const GROUPED = new Intl.NumberFormat("en-US");

/** The address as printed on a chip, cut like every HexValue: "0x839b…574e". */
export function shortAddress(address: Address): string {
  return truncateMiddle(address);
}

/** 73513287n -> "73,513,287" */
export function formatBlock(block: bigint): string {
  return GROUPED.format(block);
}

export function formatLatency(ms: number): string {
  return `${GROUPED.format(Math.round(ms))} ms`;
}

export function formatElapsed(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1)} s`;
}

export function sentenceCase(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
