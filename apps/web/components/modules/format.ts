// A fixed locale keeps server and client output identical during hydration.
const INTEGER = new Intl.NumberFormat("en-US");

/** 1234 -> "1,234" */
export function formatInteger(value: number | bigint): string {
  return INTEGER.format(value);
}

/** "3 rows", "1 row" */
export function countOf(
  count: number,
  noun: string,
  nouns = `${noun}s`,
): string {
  return `${formatInteger(count)} ${count === 1 ? noun : nouns}`;
}
