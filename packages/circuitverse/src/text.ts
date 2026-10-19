const LIST_LIMIT = 4;

/** "A", "A and B", "A, B and C", "A, B, C, D and 3 more". */
export function formatList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length > LIST_LIMIT) {
    const shown = items.slice(0, LIST_LIMIT).join(", ");
    return `${shown} and ${items.length - LIST_LIMIT} more`;
  }
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** "1 input", "3 inputs". */
export function count(n: number, noun: string, plural = `${noun}s`): string {
  return `${n} ${n === 1 ? noun : plural}`;
}

/**
 * Code-unit order, the order Python's sorted() gives these ASCII names. localeCompare
 * would make element order, and so netlist bytes, depend on the user's locale.
 */
export function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}
