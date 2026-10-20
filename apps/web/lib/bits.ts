import type { Signal } from "@gatequest/logic";
import type { Bit } from "@gatequest/tapeout";

/** Same length and the same value at every position; null (floating) only equals null. */
export function sameBits(a: readonly Signal[], b: readonly Signal[]): boolean {
  return a.length === b.length && a.every((bit, i) => bit === b[i]);
}

/** The switch positions with the input at `index` flipped. */
export function toggleBit(bits: readonly Bit[], index: number): Bit[] {
  return bits.map((bit, i) => (i === index ? (bit === 1 ? 0 : 1) : bit));
}
