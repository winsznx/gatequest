import type { Address, ChainNetwork, Hex } from "@gatequest/tapeout";
import type { KeyValueStore } from "./draft-storage";

/*
 * Transactions this browser handed to a wallet, kept in localStorage until a receipt says what
 * they did. A reload, a crash or a closed tab during the wait would otherwise forget a sent
 * transaction and offer the same one again, so the page that sent it picks the record up and
 * checks it on X Layer before it offers anything new. Everything read back is checked field by
 * field, and every storage call is guarded: private windows and blocked site data throw on access.
 */

export type SentKind = "tapeout" | "create-processor" | "mint";

export interface SentRecord {
  kind: SentKind;
  network: ChainNetwork;
  /** What it was sent to: the processor for a tape-out, the factory, or the transistors contract. */
  target: Address;
  from: Address;
  /** keccak256 of the netlist bytes a tape-out carries; null for the other kinds. */
  digest: Hex | null;
  txHash: Hex;
  /** Date.now() when the wallet returned the hash. */
  sentAt: number;
  /** The quote it was built from, as encodeQuote wrote it, so it can be confirmed after a reload. */
  quote: unknown;
}

export const SENT_KEY = "gatequest:sent";
const SENT_FORMAT = "gatequest-sent/1";
/** Far more than one learner sends before their receipts arrive; the oldest go first. */
const MAX_RECORDS = 20;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const TX_HASH = /^0x[0-9a-fA-F]{64}$/;
const KINDS: ReadonlySet<string> = new Set([
  "tapeout",
  "create-processor",
  "mint",
]);

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSentKind(value: unknown): value is SentKind {
  return typeof value === "string" && KINDS.has(value);
}

function isNetwork(value: unknown): value is ChainNetwork {
  return value === "x-layer" || value === "local-fork";
}

function isAddressText(value: unknown): value is Address {
  return typeof value === "string" && ADDRESS.test(value);
}

function isHash(value: unknown): value is Hex {
  return typeof value === "string" && TX_HASH.test(value);
}

function parseRecord(value: unknown): SentRecord | null {
  if (!isRecordObject(value)) return null;
  const { kind, network, target, from, digest, txHash, sentAt, quote } = value;
  if (
    !isSentKind(kind) ||
    !isNetwork(network) ||
    !isAddressText(target) ||
    !isAddressText(from) ||
    !(digest === null || isHash(digest)) ||
    !isHash(txHash) ||
    typeof sentAt !== "number" ||
    !Number.isFinite(sentAt)
  ) {
    return null;
  }
  return { kind, network, target, from, digest, txHash, sentAt, quote };
}

/** Every well-formed record in the store, oldest first; [] when there are none or storage is off. */
export function readSent(store: KeyValueStore | null): SentRecord[] {
  if (store === null) return [];
  let raw: string | null;
  try {
    raw = store.getItem(SENT_KEY);
  } catch {
    // Blocked site data throws on access; with nothing readable, nothing was kept.
    return [];
  }
  if (raw === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // A value another script wrote over ours is not a record of anything this page sent.
    return [];
  }
  if (
    !isRecordObject(parsed) ||
    parsed.format !== SENT_FORMAT ||
    !Array.isArray(parsed.records)
  ) {
    return [];
  }
  return parsed.records.flatMap((entry: unknown) => {
    const record = parseRecord(entry);
    return record === null ? [] : [record];
  });
}

function writeSent(
  store: KeyValueStore,
  records: readonly SentRecord[],
): boolean {
  try {
    if (records.length === 0) {
      store.removeItem(SENT_KEY);
    } else {
      store.setItem(
        SENT_KEY,
        JSON.stringify({
          format: SENT_FORMAT,
          records: records.slice(-MAX_RECORDS),
        }),
      );
    }
    return true;
  } catch {
    // A full or blocked store refuses the write; the caller says nothing more than that it failed.
    return false;
  }
}

/** Keeps a sent transaction until forgetSent; false when this browser refused to store it. */
export function rememberSent(
  store: KeyValueStore | null,
  record: SentRecord,
): boolean {
  if (store === null) return false;
  const others = readSent(store).filter(
    (kept) => kept.txHash.toLowerCase() !== record.txHash.toLowerCase(),
  );
  return writeSent(store, [...others, record]);
}

/** Drops the record of `txHash`, once a receipt has said what it did. */
export function forgetSent(store: KeyValueStore | null, txHash: Hex): void {
  if (store === null) return;
  const records = readSent(store);
  const kept = records.filter(
    (record) => record.txHash.toLowerCase() !== txHash.toLowerCase(),
  );
  if (kept.length !== records.length) writeSent(store, kept);
}

export interface SentMatch {
  kind: SentKind;
  network: ChainNetwork;
  target?: Address;
  digest?: Hex;
}

/** The newest record that matches, or null. */
export function findSent(
  store: KeyValueStore | null,
  match: SentMatch,
): SentRecord | null {
  const same = (a: string, b: string): boolean =>
    a.toLowerCase() === b.toLowerCase();
  return (
    readSent(store)
      .filter(
        (record) =>
          record.kind === match.kind &&
          record.network === match.network &&
          (match.target === undefined || same(record.target, match.target)) &&
          (match.digest === undefined ||
            (record.digest !== null && same(record.digest, match.digest))),
      )
      .at(-1) ?? null
  );
}

const BIGINT_TAG = "$bigint";

/** A quote as JSON-safe data: bigints become { "$bigint": "123" }, which decodeQuote turns back. */
export function encodeQuote(quote: unknown): unknown {
  return JSON.parse(
    JSON.stringify(quote, (_key, value: unknown) =>
      typeof value === "bigint" ? { [BIGINT_TAG]: value.toString() } : value,
    ),
  );
}

const DECIMAL = /^-?[0-9]+$/;

/** encodeQuote reversed. The result is still unknown: check it before using it as a quote. */
export function decodeQuote(json: unknown): unknown {
  return JSON.parse(JSON.stringify(json), (_key, value: unknown) => {
    if (isRecordObject(value)) {
      const keys = Object.keys(value);
      const tagged = value[BIGINT_TAG];
      if (
        keys.length === 1 &&
        typeof tagged === "string" &&
        DECIMAL.test(tagged)
      ) {
        return BigInt(tagged);
      }
    }
    return value;
  });
}

/** One field's check in a shape. */
export type FieldCheck = (value: unknown) => boolean;

export const isBigint: FieldCheck = (value) => typeof value === "bigint";
export const isNumber: FieldCheck = (value) =>
  typeof value === "number" && Number.isFinite(value);
export const isBoolean: FieldCheck = (value) => typeof value === "boolean";
export const isString: FieldCheck = (value) => typeof value === "string";
export const isAddress: FieldCheck = isAddressText;
export const isHexText: FieldCheck = (value) =>
  typeof value === "string" && /^0x[0-9a-fA-F]*$/.test(value);
export const isObject: FieldCheck = isRecordObject;
export const isNetworkName: FieldCheck = isNetwork;

export function isArrayOf(check: FieldCheck): FieldCheck {
  return (value) => Array.isArray(value) && value.every(check);
}

export function orNull(check: FieldCheck): FieldCheck {
  return (value) => value === null || check(value);
}

/** True when every field the shape names passes its check. */
export function hasShape(
  value: unknown,
  shape: Readonly<Record<string, FieldCheck>>,
): value is Record<string, unknown> {
  if (!isRecordObject(value)) return false;
  return Object.entries(shape).every(([field, check]) => check(value[field]));
}
