import { keccak256, numberToHex, toHex } from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TapeoutChainError } from "./errors";
import { findTransaction } from "./write-path";

const RPC_URLS = ["https://rpc.xlayer.tech"];
const TX_HASH = keccak256(toHex("gatequest/find-transaction"));

/** What eth_getTransactionByHash returns for a transaction X Layer mined. */
const MINED = {
  hash: TX_HASH,
  blockNumber: numberToHex(73_700_031n),
  from: "0xDE0Dd3A349628b6337d6C42C653498ef24622455",
};

/**
 * An X Layer endpoint that answers eth_chainId with 196 and eth_getTransactionByHash from
 * `lookups`, one answer per call; the last answer repeats.
 */
function stubEndpoint(lookups: readonly (unknown | Error)[]): {
  asked: () => number;
} {
  let asked = 0;
  vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
    const body: unknown = JSON.parse(String(init?.body));
    const { id, method } = body as { id: number; method: string };
    if (method === "eth_chainId") {
      return Response.json({ jsonrpc: "2.0", id, result: numberToHex(196) });
    }
    const answer = lookups[Math.min(asked, lookups.length - 1)];
    asked += 1;
    if (answer instanceof Error) throw answer;
    return Response.json({ jsonrpc: "2.0", id, result: answer ?? null });
  });
  return { asked: () => asked };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("findTransaction", () => {
  it("finds a transaction the network knows on the first answer", async () => {
    // #given
    stubEndpoint([MINED]);
    // #when
    const lookup = await findTransaction({
      txHash: TX_HASH,
      rpcUrls: RPC_URLS,
    });
    // #then
    expect(lookup).toEqual({
      network: "x-layer",
      txHash: TX_HASH,
      found: true,
    });
  });

  it("keeps asking until a transaction that was just sent shows up", async () => {
    // #given
    const endpoint = stubEndpoint([null, MINED]);
    // #when
    const lookup = await findTransaction({
      txHash: TX_HASH,
      rpcUrls: RPC_URLS,
      windowMs: 5_000,
    });
    // #then
    expect({ found: lookup.found, asked: endpoint.asked() }).toEqual({
      found: true,
      asked: 2,
    });
  });

  it("says the network doesn't know a transaction it never returned within the window", async () => {
    // #given a transaction signed for another chain, which X Layer never sees
    stubEndpoint([null]);
    // #when
    const lookup = await findTransaction({
      txHash: TX_HASH,
      rpcUrls: RPC_URLS,
      windowMs: 200,
    });
    // #then
    expect(lookup.found).toBe(false);
  });

  it("rejects instead of saying not found when no endpoint answered", async () => {
    // #given
    stubEndpoint([new TypeError("fetch failed")]);
    // #when
    const lookup = findTransaction({
      txHash: TX_HASH,
      rpcUrls: RPC_URLS,
      windowMs: 200,
    });
    // #then
    await expect(lookup).rejects.toBeInstanceOf(TapeoutChainError);
  });

  it("stops when the caller cancels", async () => {
    // #given
    stubEndpoint([null]);
    const controller = new AbortController();
    const lookup = findTransaction({
      txHash: TX_HASH,
      rpcUrls: RPC_URLS,
      windowMs: 60_000,
      signal: controller.signal,
    });
    // #when
    setTimeout(() => controller.abort(), 50);
    // #then
    await expect(lookup).rejects.toMatchObject({ code: "ABORTED" });
  });

  it("refuses a hash that is not 32 bytes before asking anything", async () => {
    // #given
    const endpoint = stubEndpoint([MINED]);
    // #when
    const lookup = findTransaction({ txHash: "0x1234", rpcUrls: RPC_URLS });
    // #then
    await expect(lookup).rejects.toBeInstanceOf(RangeError);
    expect(endpoint.asked()).toBe(0);
  });
});
