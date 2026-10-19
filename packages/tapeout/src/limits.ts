/** Bounds from TAP-02 §2 and §3. */
export const MAX_PINS = 2 ** 16;
export const MAX_SIGNALS = 2 ** 24;
export const MAX_STATE = 2 ** 24;
export const MAX_GATES = 2 ** 32 - 1;

/** Wire-format field limits (TAP-02 §2): u24 signal indices, u8 REF pin counts, u64 circuit ids. */
export const MAX_U24 = 2 ** 24 - 1;
export const MAX_U8 = 255;
export const MAX_U64 = 2n ** 64n - 1n;

/** True when `signal` is a valid index smaller than `limit`. */
export function isSignalBelow(signal: number, limit: number): boolean {
  return Number.isInteger(signal) && signal >= 0 && signal < limit;
}

/** True when `count` is a pin count from `min` to 65,536. */
export function isPinCount(count: number, min: number): boolean {
  return Number.isInteger(count) && count >= min && count <= MAX_PINS;
}
