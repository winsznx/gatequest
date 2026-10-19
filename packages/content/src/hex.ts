import type { Hex } from "@gatequest/tapeout";

const HEX_BYTES = /^0x(?:[0-9a-fA-F]{2})*$/;

/** True for 0x-prefixed hex made of whole bytes ("0x" is zero bytes). */
export function isHexBytes(value: string): value is Hex {
  return HEX_BYTES.test(value);
}

export function hexToBytes(hex: Hex): Uint8Array {
  if (!isHexBytes(hex)) {
    throw new TypeError(
      `expected 0x-prefixed hex with whole bytes, got "${hex}"`,
    );
  }
  const bytes = new Uint8Array((hex.length - 2) / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(2 + 2 * i, 4 + 2 * i), 16);
  }
  return bytes;
}

/** Lowercase 0x-prefixed hex, as the chain returns bytes. */
export function bytesToHex(bytes: Uint8Array): Hex {
  let digits = "";
  for (const byte of bytes) digits += byte.toString(16).padStart(2, "0");
  return `0x${digits}`;
}
