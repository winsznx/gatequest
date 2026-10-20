import { getModule } from "@gatequest/content";
import {
  type Address,
  decodeNetlist,
  type Hex,
  netlistDigest,
  PINNED_IMPLEMENTATIONS,
  type TapeoutQuote,
} from "@gatequest/tapeout";
import { hexToBytes } from "viem";
import { describe, expect, it } from "vitest";
import type { KeyValueStore } from "./draft-storage";
import { encodeQuote, rememberSent } from "./sent-transactions";
import {
  comparedOnChain,
  sentTapeout,
  tapeoutQuoteChange,
} from "./tapeout-flow";

/** TAPEOUT_FEE on every X Layer processor read so far (write-path-verification.md, env-4). */
const FEE = 1_300_000_000_000_000n;
/** The GateQuest processor createCPU made on the fork in evidence/chain/fork-rehearsal-2026-10-19T22-19-13Z.json. */
const CPU: Address = "0x801D91fd7859344672eEfEeEb8730F22Aa817B08";
const FROM: Address = "0xDE0Dd3A349628b6337d6C42C653498ef24622455";

/** A ready quote for a one-REF parent, as quoteTapeout shapes it. */
function quote(overrides: Partial<TapeoutQuote> = {}): TapeoutQuote {
  return {
    chainId: 196,
    network: "x-layer",
    issuedAt: 1_760_900_000_000,
    blockNumber: 73_700_000n,
    cpu: CPU,
    cpuName: "GateQuest",
    registered: true,
    processorCodeHash:
      "0x57aa306fd0be97087da3534e03398f5ff4efd533b5be4e45a405ce86fa6717d5",
    from: FROM,
    netlist: { nIn: 2, nOut: 1, elements: [] },
    bytes: "0x",
    nIn: 2,
    nOut: 1,
    counts: { nand: 0, latch: 0, ref: 1 },
    issues: [],
    children: [],
    expectedInfo: { nIn: 2, nOut: 1, nState: 0, gateCount: 4 },
    fee: FEE,
    transistors: { needed: { nand: 0n, latch: 0n }, held: null },
    predictedCircuitId: 3n,
    dryRunError: null,
    gasLimit: 280_000n,
    gasPrice: 20_000_000n,
    maxCostWei: FEE + 280_000n * 20_000_000n,
    implementation: {
      ok: true,
      expected: PINNED_IMPLEMENTATIONS,
      actual: { ...PINNED_IMPLEMENTATIONS },
    },
    ready: true,
    blockers: [],
    ...overrides,
  };
}

describe("tapeoutQuoteChange", () => {
  it("sends a fresh quote on when only gas and the predicted id moved", () => {
    // #given
    const fresh = quote({ gasPrice: 40_000_000n, predictedCircuitId: 4n });
    // #when
    const change = tapeoutQuoteChange(quote(), fresh);
    // #then
    expect(change).toBeNull();
  });

  it("goes back to the review when the fresh quote is blocked", () => {
    // #given
    const fresh = quote({
      ready: false,
      blockers: ["TapeOut's contracts have changed."],
    });
    // #when
    const change = tapeoutQuoteChange(quote(), fresh);
    // #then
    expect(change).toEqual({ kind: "blocked" });
  });

  it("goes back to the review when the fee changed", () => {
    // #given
    const fresh = quote({ fee: 2_000_000_000_000_000n });
    // #when
    const change = tapeoutQuoteChange(quote(), fresh);
    // #then
    expect(change).toEqual({
      kind: "changed",
      message:
        "The publishing fee changed from 0.0013 OKB to 0.002 OKB since you reviewed it. Check the new quote, then publish.",
    });
  });

  it("goes back to the review when another network answered", () => {
    // #given
    const fresh = quote({ network: "local-fork" });
    // #when
    const change = tapeoutQuoteChange(quote(), fresh);
    // #then
    expect(change?.kind).toBe("changed");
  });
});

describe("comparedOnChain", () => {
  it("compares every row of a stateless circuit of up to 8 inputs", () => {
    // #given
    const eightInputs = quote({ nIn: 8 });
    // #when
    const compared = comparedOnChain(eightInputs);
    // #then
    expect(compared).toBe(true);
  });

  it("does not compare a circuit with state or more than 8 inputs", () => {
    // #given
    const stateful = quote({
      expectedInfo: { nIn: 2, nOut: 1, nState: 1, gateCount: 4 },
    });
    const wide = quote({ nIn: 9 });
    // #when
    const compared = [stateful, wide].map(comparedOnChain);
    // #then
    expect(compared).toEqual([false, false]);
  });
});

/** A Storage stand-in for the records a reload picks up. */
function memoryStore(): KeyValueStore {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
}

/** XOR #1 on OnlyTestXLayer's netlist, standing in for a compiled board. */
const BYTES: Hex = getModule("xor-tapeout-1").netlist;
const DIGEST = netlistDigest(hexToBytes(BYTES));
const TX_HASH: Hex = `0x${"5a".repeat(32)}`;

function sentQuote(overrides: Partial<TapeoutQuote> = {}): TapeoutQuote {
  return quote({
    bytes: BYTES,
    netlist: { nIn: 2, nOut: 1, elements: decodeNetlist(hexToBytes(BYTES), 2) },
    ...overrides,
  });
}

function storeWith(stored: unknown, digest: Hex = DIGEST): KeyValueStore {
  const store = memoryStore();
  rememberSent(store, {
    kind: "tapeout",
    network: "x-layer",
    target: CPU,
    from: FROM,
    digest,
    txHash: TX_HASH,
    sentAt: 1_760_900_000_000,
    quote: stored,
  });
  return store;
}

describe("sentTapeout", () => {
  it("picks up a tape-out this browser sent for the same board, with its quote", () => {
    // #given
    const store = storeWith(encodeQuote(sentQuote()));
    // #when
    const sent = sentTapeout(store, {
      network: "x-layer",
      cpu: CPU,
      digest: DIGEST,
    });
    // #then
    expect(sent).toEqual({ txHash: TX_HASH, quote: sentQuote(), from: FROM });
  });

  it("leaves a tape-out of another board alone", () => {
    // #given
    const store = storeWith(encodeQuote(sentQuote()));
    // #when
    const sent = sentTapeout(store, {
      network: "x-layer",
      cpu: CPU,
      digest: `0x${"00".repeat(32)}`,
    });
    // #then
    expect(sent).toBeNull();
  });

  it("refuses a stored quote whose bytes are not the ones its record names", () => {
    // #given a record whose digest matches the board but whose quote carries other bytes
    const store = storeWith(
      encodeQuote(sentQuote({ bytes: getModule("and-gatesmith-1").netlist })),
    );
    // #when
    const sent = sentTapeout(store, {
      network: "x-layer",
      cpu: CPU,
      digest: DIGEST,
    });
    // #then
    expect(sent).toBeNull();
  });

  it("refuses a stored quote that is missing what a confirmation needs", () => {
    // #given
    const { fee: _fee, ...withoutFee } = sentQuote();
    const store = storeWith(encodeQuote(withoutFee));
    // #when
    const sent = sentTapeout(store, {
      network: "x-layer",
      cpu: CPU,
      digest: DIGEST,
    });
    // #then
    expect(sent).toBeNull();
  });
});
