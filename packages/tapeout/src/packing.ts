import { bytesToHex } from "viem";
import type { Bit, Hex } from "./types";

/** TAP-02 caps signals (and therefore state) at 2^24, so no vector we pack or unpack is longer. */
const MAX_VECTOR_BITS = 2 ** 24;
/** indexToBits/bitsToIndex use plain numbers, which stay exact up to 2^53. */
const MAX_INDEX_BITS = 53;

/**
 * Packs bits LSB-first (TAP-02 §5): bit i is bit (i mod 8) of byte floor(i / 8).
 * Returns exactly ceil(n / 8) bytes with the unused high bits zero, as lowercase hex; [] packs to "0x".
 */
export function packBits(bits: readonly Bit[]): Hex {
  if (bits.length > MAX_VECTOR_BITS) {
    throw new RangeError(
      `cannot pack ${bits.length} bits; TAP-02 vectors hold at most ${MAX_VECTOR_BITS}`,
    );
  }
  const bytes = new Uint8Array(Math.ceil(bits.length / 8));
  bits.forEach((bit, i) => {
    assertBit(bit, i);
    if (bit === 1) {
      const byteIndex = i >> 3;
      bytes[byteIndex] = (bytes[byteIndex] ?? 0) | (1 << (i & 7));
    }
  });
  return bytesToHex(bytes);
}

/**
 * Reads n bits the way the processor contracts read inputs and state: a bit whose byte is past
 * the end reads as 0, and bytes or bits beyond n are ignored.
 */
export function unpackBits(data: Hex | Uint8Array, n: number): Bit[] {
  if (!Number.isInteger(n) || n < 0 || n > MAX_VECTOR_BITS) {
    throw new RangeError(
      `bit count must be an integer from 0 to ${MAX_VECTOR_BITS}, got ${n}`,
    );
  }
  const bytes = typeof data === "string" ? parseHexBytes(data) : data;
  return Array.from({ length: n }, (_, i) => {
    const byte = bytes[i >> 3];
    return byte !== undefined && ((byte >> (i & 7)) & 1) === 1 ? 1 : 0;
  });
}

/** The n input bits of a truth-table row, LSB-first: bit i of `index` is input i. */
export function indexToBits(index: number, n: number): Bit[] {
  if (!Number.isInteger(n) || n < 0 || n > MAX_INDEX_BITS) {
    throw new RangeError(
      `bit count must be an integer from 0 to ${MAX_INDEX_BITS}, got ${n}`,
    );
  }
  if (!Number.isSafeInteger(index) || index < 0 || index >= 2 ** n) {
    throw new RangeError(`index ${index} does not fit in ${n} bits`);
  }
  return Array.from({ length: n }, (_, i) =>
    Math.floor(index / 2 ** i) % 2 === 1 ? 1 : 0,
  );
}

/** Inverse of indexToBits: the integer whose bit i is bits[i]. */
export function bitsToIndex(bits: readonly Bit[]): number {
  if (bits.length > MAX_INDEX_BITS) {
    throw new RangeError(
      `cannot index ${bits.length} bits exactly; the limit is ${MAX_INDEX_BITS}`,
    );
  }
  let index = 0;
  bits.forEach((bit, i) => {
    assertBit(bit, i);
    index += bit * 2 ** i;
  });
  return index;
}

function assertBit(bit: unknown, position: number): void {
  if (bit !== 0 && bit !== 1) {
    throw new RangeError(`bit ${position} must be 0 or 1, got ${String(bit)}`);
  }
}

function parseHexBytes(hex: string): Uint8Array {
  if (!/^0x(?:[0-9a-fA-F]{2})*$/.test(hex)) {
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
