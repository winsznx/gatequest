import type { Address, Hex } from "@gatequest/tapeout";
import { describe, expect, it } from "vitest";
import type { KeyValueStore } from "./draft-storage";
import {
  decodeQuote,
  encodeQuote,
  findSent,
  forgetSent,
  readSent,
  rememberSent,
  SENT_KEY,
  type SentRecord,
} from "./sent-transactions";

/** A Storage stand-in; `refuses` makes every write throw, as a full or blocked store does. */
function memoryStore(refuses = false): KeyValueStore & {
  values: Map<string, string>;
} {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      if (refuses) throw new DOMException("full", "QuotaExceededError");
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
}

/** The GateQuest processor createCPU made on the fork (fork-rehearsal-2026-10-19T22-19-13Z.json). */
const CPU: Address = "0x801D91fd7859344672eEfEeEb8730F22Aa817B08";
const FROM: Address = "0xDE0Dd3A349628b6337d6C42C653498ef24622455";
const DIGEST: Hex =
  "0xbff83b30c2a5a4f6c0b5a6e8f4c2d1e0a9b8c7d6e5f4a3b2c1d0e9f8a7b62a0b";
const TX_ONE: Hex = `0x${"11".repeat(32)}`;
const TX_TWO: Hex = `0x${"22".repeat(32)}`;

function record(overrides: Partial<SentRecord> = {}): SentRecord {
  return {
    kind: "tapeout",
    network: "x-layer",
    target: CPU,
    from: FROM,
    digest: DIGEST,
    txHash: TX_ONE,
    sentAt: 1_760_900_000_000,
    quote: encodeQuote({ fee: 1_300_000_000_000_000n }),
    ...overrides,
  };
}

describe("encodeQuote and decodeQuote", () => {
  it("brings bigints back, nested ones included", () => {
    // #given
    const quote = {
      fee: 1_300_000_000_000_000n,
      netlist: { elements: [{ op: "REF", id: 2n }] },
      gasLimit: null,
    };
    // #when
    const decoded = decodeQuote(JSON.parse(JSON.stringify(encodeQuote(quote))));
    // #then
    expect(decoded).toEqual(quote);
  });

  it("leaves an object that only looks tagged alone", () => {
    // #given
    const json = { amount: { $bigint: "12", unit: "wei" } };
    // #when
    const decoded = decodeQuote(json);
    // #then
    expect(decoded).toEqual(json);
  });
});

describe("rememberSent, findSent and forgetSent", () => {
  it("finds a tape-out by its network, processor and digest", () => {
    // #given
    const store = memoryStore();
    rememberSent(store, record());
    // #when
    const found = findSent(store, {
      kind: "tapeout",
      network: "x-layer",
      target: CPU,
      digest: DIGEST,
    });
    // #then
    expect(found?.txHash).toBe(TX_ONE);
  });

  it("finds nothing for another board's digest or another network", () => {
    // #given
    const store = memoryStore();
    rememberSent(store, record());
    // #when
    const otherBoard = findSent(store, {
      kind: "tapeout",
      network: "x-layer",
      digest: `0x${"ee".repeat(32)}`,
    });
    const otherNetwork = findSent(store, {
      kind: "tapeout",
      network: "local-fork",
    });
    // #then
    expect({ otherBoard, otherNetwork }).toEqual({
      otherBoard: null,
      otherNetwork: null,
    });
  });

  it("returns the newest of two records that match", () => {
    // #given
    const store = memoryStore();
    rememberSent(store, record({ txHash: TX_ONE }));
    rememberSent(store, record({ txHash: TX_TWO }));
    // #when
    const found = findSent(store, { kind: "tapeout", network: "x-layer" });
    // #then
    expect(found?.txHash).toBe(TX_TWO);
  });

  it("forgets one transaction and keeps the other", () => {
    // #given
    const store = memoryStore();
    rememberSent(store, record({ txHash: TX_ONE }));
    rememberSent(store, record({ txHash: TX_TWO }));
    // #when
    forgetSent(store, TX_TWO);
    // #then
    expect(readSent(store).map((kept) => kept.txHash)).toEqual([TX_ONE]);
  });

  it("removes the key once nothing is left", () => {
    // #given
    const store = memoryStore();
    rememberSent(store, record());
    // #when
    forgetSent(store, TX_ONE);
    // #then
    expect(store.values.has(SENT_KEY)).toBe(false);
  });

  it("says so when the browser refuses to store the record", () => {
    // #given
    const store = memoryStore(true);
    // #when
    const kept = rememberSent(store, record());
    // #then
    expect(kept).toBe(false);
  });

  it("reads nothing from a value that is not its own format", () => {
    // #given
    const store = memoryStore();
    store.values.set(SENT_KEY, JSON.stringify({ records: [record()] }));
    // #when
    const records = readSent(store);
    // #then
    expect(records).toEqual([]);
  });

  it("skips a record with a malformed hash and keeps the well-formed ones", () => {
    // #given
    const store = memoryStore();
    store.values.set(
      SENT_KEY,
      JSON.stringify({
        format: "gatequest-sent/1",
        records: [record({ txHash: "0x1234" }), record({ txHash: TX_TWO })],
      }),
    );
    // #when
    const records = readSent(store);
    // #then
    expect(records.map((kept) => kept.txHash)).toEqual([TX_TWO]);
  });

  it("works without storage, keeping nothing", () => {
    // #given
    const store = null;
    // #when
    const kept = rememberSent(store, record());
    // #then
    expect({
      kept,
      found: findSent(store, { kind: "mint", network: "x-layer" }),
    }).toEqual({
      kept: false,
      found: null,
    });
  });
});
