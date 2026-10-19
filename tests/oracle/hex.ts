export type HexString = `0x${string}`;

export function hexToBytes(hex: string): Uint8Array {
  if (!/^0x(?:[0-9a-fA-F]{2})*$/.test(hex)) {
    throw new TypeError(
      `expected an even-length 0x-prefixed hex string, got ${hex}`,
    );
  }
  const body = hex.slice(2);
  const bytes = new Uint8Array(body.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(body.slice(2 * i, 2 * i + 2), 16);
  }
  return bytes;
}

export function bytesToHex(bytes: Uint8Array): HexString {
  return `0x${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** Joins hex fragments written with or without a 0x prefix, for hand-encoded records. */
export function concatHex(...parts: string[]): HexString {
  return `0x${parts.map((part) => part.replace(/^0x/, "")).join("")}`;
}
