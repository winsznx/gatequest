/** One key per chain identity (processor, circuit id), whatever the letter case of the address. */
export function chainKey(cpu: string, circuitId: string): string {
  return `${cpu.toLowerCase()}#${circuitId}`;
}

/** Hex strings, addresses included, are equal whatever their letter case. */
export function sameHex(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** sameHex for an address that may be missing, as the `to` of a contract creation is. */
export function sameAddress(a: string | null, b: string): boolean {
  return a !== null && sameHex(a, b);
}
