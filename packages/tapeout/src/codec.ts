import { bytesToHex, getAddress, keccak256 } from "viem";
import { MAX_PINS, MAX_U8, MAX_U24, MAX_U64 } from "./limits";
import type { Address, Element, Hex, NetlistIssueCode } from "./types";

const OP_NAND = 0x00;
const OP_LATCH = 0x01;
const OP_REF = 0x02;

const NAND_LENGTH = 7;
const LATCH_LENGTH = 4;
/** opcode + cpu(20) + id(8) + nIns(1) + nOuts(1), before the 3-byte input indices. */
const REF_HEADER_LENGTH = 31;

/** A netlist that cannot be decoded or evaluated, with the TAP-02 revert reason it corresponds to. */
export class NetlistError extends Error {
  readonly code: NetlistIssueCode;
  readonly offset?: number;
  readonly element?: number;

  constructor(
    code: NetlistIssueCode,
    message: string,
    location: { offset?: number; element?: number } = {},
  ) {
    super(message);
    this.name = "NetlistError";
    this.code = code;
    this.offset = location.offset;
    this.element = location.element;
  }
}

/**
 * Encodes elements as TAP-02 records (§2). Throws RangeError for a value the wire format cannot
 * hold; it does not check well-formedness, which is checkNetlist's job.
 */
export function encodeNetlist(elements: readonly Element[]): Uint8Array {
  const length = elements.reduce(
    (total, element, index) => total + recordLength(element, index),
    0,
  );
  const out = new Uint8Array(length);
  let p = 0;
  for (const element of elements) {
    switch (element.op) {
      case "NAND":
        out[p] = OP_NAND;
        writeU24(out, p + 1, element.a);
        writeU24(out, p + 4, element.b);
        p += NAND_LENGTH;
        break;
      case "LATCH":
        out[p] = OP_LATCH;
        writeU24(out, p + 1, element.d);
        p += LATCH_LENGTH;
        break;
      case "REF":
        out[p] = OP_REF;
        out.set(addressBytes(element.cpu), p + 1);
        writeU64(out, p + 21, element.id);
        out[p + 29] = element.nIns;
        out[p + 30] = element.nOuts;
        for (const [j, signal] of element.ins.entries()) {
          writeU24(out, p + REF_HEADER_LENGTH + 3 * j, signal);
        }
        p += REF_HEADER_LENGTH + 3 * element.nIns;
        break;
    }
  }
  return out;
}

/**
 * Decodes TAP-02 records. Every read is bounds-checked before it happens (§7.2) and the REF input
 * list grows one read at a time, so nothing is allocated for a count the bytes do not back. Throws
 * NetlistError with code "bad opcode" or "truncated record"; the offset is the byte where the
 * reference decoder stops. Throws RangeError for an nIn outside 0 to 65,536. checkNetlistBytes
 * reports all of these as issues, in the order `tapeout` would revert. REF processor addresses
 * come back EIP-55 checksummed, as viem returns addresses.
 */
export function decodeNetlist(bytes: Uint8Array, nIn: number): Element[] {
  if (!Number.isInteger(nIn) || nIn < 0 || nIn > MAX_PINS) {
    throw new RangeError(
      `nIn must be an integer from 0 to ${MAX_PINS}, got ${nIn}`,
    );
  }
  const { elements, stop } = scanRecords(bytes);
  if (stop !== undefined) throw stop.error;
  return elements;
}

/** keccak256 of the netlist bytes: a stable identity for a compiled draft. */
export function netlistDigest(bytes: Uint8Array): Hex {
  return keccak256(bytes);
}

/** What has been read of the record being decoded. */
interface RecordProgress {
  op?: Element["op"];
  /** Signal fields read so far (NAND a then b, REF ins in order). */
  signals: number[];
}

/** Why a scan stopped, and what it had read of the record it stopped in. */
export interface RecordStop extends RecordProgress {
  error: NetlistError;
}

/**
 * Decodes records until the bytes end or stop making sense. Unlike decodeNetlist it returns the
 * complete records read before a bad opcode or a cut-off record, so a caller can check them the
 * way the processor does before it reaches the bad record.
 */
export function scanRecords(bytes: Uint8Array): {
  elements: Element[];
  stop?: RecordStop;
} {
  const reader = new RecordReader(bytes);
  const elements: Element[] = [];
  while (!reader.done) {
    const progress: RecordProgress = { signals: [] };
    try {
      elements.push(decodeRecord(reader, elements.length, progress));
    } catch (error) {
      if (!(error instanceof NetlistError)) throw error;
      return { elements, stop: { ...progress, error } };
    }
  }
  return { elements };
}

function decodeRecord(
  reader: RecordReader,
  element: number,
  progress: RecordProgress,
): Element {
  const start = reader.offset;
  const op = reader.u8(element);
  const signal = (): number => {
    const value = reader.u24(element);
    progress.signals.push(value);
    return value;
  };
  switch (op) {
    case OP_NAND: {
      progress.op = "NAND";
      const a = signal();
      return { op: "NAND", a, b: signal() };
    }
    case OP_LATCH:
      progress.op = "LATCH";
      return { op: "LATCH", d: reader.u24(element) };
    case OP_REF: {
      progress.op = "REF";
      const cpu = getAddress(bytesToHex(reader.take(20, element)));
      const id = reader.u64(element);
      const nIns = reader.u8(element);
      const nOuts = reader.u8(element);
      for (let k = 0; k < nIns; k++) signal();
      return { op: "REF", cpu, id, nIns, nOuts, ins: [...progress.signals] };
    }
    default:
      throw new NetlistError(
        "bad opcode",
        `unknown opcode 0x${op.toString(16).padStart(2, "0")} at byte ${start}`,
        { offset: start, element },
      );
  }
}

class RecordReader {
  offset = 0;

  constructor(private readonly bytes: Uint8Array) {}

  get done(): boolean {
    return this.offset >= this.bytes.length;
  }

  /** Reads one field, failing at its first byte when the record is cut off there, as the reference decoder does. */
  take(length: number, element: number): Uint8Array {
    if (length > this.bytes.length - this.offset) {
      throw new NetlistError(
        "truncated record",
        `truncated record at byte ${this.offset}`,
        { offset: this.offset, element },
      );
    }
    const field = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return field;
  }

  u8(element: number): number {
    return this.take(1, element)[0] ?? 0;
  }

  u24(element: number): number {
    const [b0 = 0, b1 = 0, b2 = 0] = this.take(3, element);
    return (b0 << 16) | (b1 << 8) | b2;
  }

  u64(element: number): bigint {
    return this.take(8, element).reduce(
      (value, byte) => (value << 8n) | BigInt(byte),
      0n,
    );
  }
}

function recordLength(element: Element, index: number): number {
  switch (element.op) {
    case "NAND":
      assertU24(element.a, index, "a");
      assertU24(element.b, index, "b");
      return NAND_LENGTH;
    case "LATCH":
      assertU24(element.d, index, "d");
      return LATCH_LENGTH;
    case "REF":
      addressBytes(element.cpu, index);
      if (
        typeof element.id !== "bigint" ||
        element.id < 0n ||
        element.id > MAX_U64
      ) {
        throw new RangeError(
          `element ${index}: REF id must be a u64 bigint, got ${String(element.id)}`,
        );
      }
      assertU8(element.nIns, index, "nIns");
      assertU8(element.nOuts, index, "nOuts");
      if (element.ins.length !== element.nIns) {
        throw new RangeError(
          `element ${index}: REF declares nIns=${element.nIns} but lists ${element.ins.length} input signals`,
        );
      }
      for (const [j, signal] of element.ins.entries()) {
        assertU24(signal, index, `ins[${j}]`);
      }
      return REF_HEADER_LENGTH + 3 * element.nIns;
    default: {
      // Unreachable for typed callers; kept for plain-JS callers and as an exhaustiveness check.
      const unexpected: never = element;
      throw new RangeError(
        `element ${index}: unknown op ${String((unexpected as { op?: unknown }).op)}`,
      );
    }
  }
}

function assertU24(value: number, index: number, field: string): void {
  if (!Number.isInteger(value) || value < 0 || value > MAX_U24) {
    throw new RangeError(
      `element ${index}: ${field} must be a signal index from 0 to ${MAX_U24}, got ${value}`,
    );
  }
}

function assertU8(value: number, index: number, field: string): void {
  if (!Number.isInteger(value) || value < 0 || value > MAX_U8) {
    throw new RangeError(
      `element ${index}: ${field} must be an integer from 0 to ${MAX_U8}, got ${value}`,
    );
  }
}

function addressBytes(address: Address, index?: number): Uint8Array {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
    const where = index === undefined ? "" : `element ${index}: `;
    throw new RangeError(
      `${where}REF cpu must be a 20-byte hex address, got "${address}"`,
    );
  }
  const bytes = new Uint8Array(20);
  for (let i = 0; i < 20; i++) {
    bytes[i] = Number.parseInt(address.slice(2 + 2 * i, 4 + 2 * i), 16);
  }
  return bytes;
}

function writeU24(out: Uint8Array, at: number, value: number): void {
  out[at] = (value >>> 16) & 0xff;
  out[at + 1] = (value >>> 8) & 0xff;
  out[at + 2] = value & 0xff;
}

function writeU64(out: Uint8Array, at: number, value: bigint): void {
  for (let i = 7; i >= 0; i--) {
    out[at + (7 - i)] = Number((value >> BigInt(8 * i)) & 0xffn);
  }
}
