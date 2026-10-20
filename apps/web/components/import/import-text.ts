import { SUPPORTED_ELEMENT_TYPES } from "@gatequest/circuitverse";

/** "1 input", "3 inputs". */
export function plural(n: number, noun: string, many = `${noun}s`): string {
  return `${n} ${n === 1 ? noun : many}`;
}

const GROUPED = new Intl.NumberFormat("en-US");

/** 7212 -> "7,212". A fixed locale keeps server and client output identical. */
export function grouped(n: number | bigint): string {
  return GROUPED.format(n);
}

/** The gate classes the importer lowers to NAND, such as "AndGate". */
export const GATE_TYPES: ReadonlySet<string> = new Set(
  SUPPORTED_ELEMENT_TYPES.filter(
    (type) => type !== "Input" && type !== "Output",
  ),
);

/** "AND", "OR", "NOT"... in the importer's own order. */
export const GATE_WORDS: readonly string[] = [...GATE_TYPES].map((type) =>
  type.replace(/Gate$/, "").toUpperCase(),
);

/**
 * How an element is named in the importer's own messages: its label, or `Output[3]` when
 * the file gives it none. Labels come from the user's file and are shown as text only.
 */
export function elementName(
  type: string,
  index: number,
  label: string | null,
): string {
  return label ?? `${type}[${index}]`;
}
