import type { CircuitRef } from "./types";

/** Case-insensitive identity of a circuit, for maps and dedupe. */
export function refKey(ref: CircuitRef): string {
  return `${ref.cpu.toLowerCase()}#${ref.id}`;
}

/** Short human label such as "0x839b…574e #1". */
export function refLabel(ref: CircuitRef): string {
  return `${ref.cpu.slice(0, 6)}…${ref.cpu.slice(-4)} #${ref.id}`;
}
