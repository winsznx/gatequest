#!/usr/bin/env node
// Local JSON-RPC relay for `anvil --fork-url`: forwards read-only methods to the public X Layer RPC with
// pacing, retries and a cache. rpc.xlayer.tech sits behind CloudFront and intermittently answers 502;
// anvil 1.7.1 does not retry a 502 and panics when it hits one while loading the EIP-2935 system
// contract ("pre-execution changes failed"). Reads pinned to a block number are immutable, so they are
// cached for the life of the process. Any method outside READ_METHODS is rejected, so nothing that
// changes chain state can reach the upstream through this relay.
//
//   UPSTREAM=https://rpc.xlayer.tech PORT=8648 node rpc-retry-proxy.mjs
//   anvil --fork-url http://127.0.0.1:8648 --chain-id 196 --port 8647 --auto-impersonate --fork-block-number <N>

import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

const UPSTREAM = process.env.UPSTREAM ?? "https://rpc.xlayer.tech";
const PORT = Number(process.env.PORT ?? 8648);
const MIN_INTERVAL_MS = Number(process.env.MIN_INTERVAL_MS ?? 160);
const MAX_ATTEMPTS = 8;

const READ_METHODS = new Set([
  "eth_chainId",
  "net_version",
  "web3_clientVersion",
  "eth_blockNumber",
  "eth_gasPrice",
  "eth_maxPriorityFeePerGas",
  "eth_feeHistory",
  "eth_getBlockByNumber",
  "eth_getBlockByHash",
  "eth_getBalance",
  "eth_getCode",
  "eth_getStorageAt",
  "eth_getTransactionCount",
  "eth_getTransactionByHash",
  "eth_getTransactionReceipt",
  "eth_getProof",
  "eth_call",
]);
const BLOCK_TAGS = new Set([
  "latest",
  "pending",
  "safe",
  "finalized",
  "earliest",
]);

const cache = new Map();
const stats = {
  requests: 0,
  upstream: 0,
  retries: 0,
  cacheHits: 0,
  rejected: 0,
};
let nextSlot = 0;

const isPinned = ({ method, params = [] }) => {
  if (method === "eth_chainId" || method === "net_version") return true;
  if (method === "eth_getBlockByNumber") return !BLOCK_TAGS.has(params[0]);
  if (
    [
      "eth_getBlockByHash",
      "eth_getTransactionByHash",
      "eth_getTransactionReceipt",
    ].includes(method)
  )
    return true;
  const last = params.at(-1);
  if (
    [
      "eth_getBalance",
      "eth_getCode",
      "eth_getTransactionCount",
      "eth_getStorageAt",
      "eth_getProof",
      "eth_call",
    ].includes(method)
  ) {
    return typeof last === "string"
      ? !BLOCK_TAGS.has(last)
      : typeof last === "object" && last !== null && "blockHash" in last;
  }
  return false;
};
const cacheKey = ({ method, params = [] }) => JSON.stringify([method, params]);

const upstream = async (payload) => {
  for (let attempt = 1; ; attempt += 1) {
    const now = Date.now();
    const wait = Math.max(0, nextSlot - now);
    nextSlot = Math.max(now, nextSlot) + MIN_INTERVAL_MS;
    if (wait > 0) await sleep(wait);
    stats.upstream += 1;
    let retryable;
    try {
      const res = await fetch(UPSTREAM, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        const body = await res.json();
        const items = Array.isArray(body) ? body : [body];
        if (
          !items.some((r) => r?.error && [429, -32005].includes(r.error.code))
        )
          return body;
        retryable = `rpc rate limit ${JSON.stringify(items.find((r) => r?.error)?.error)}`;
      } else if (res.status === 429 || res.status >= 500) {
        retryable = `HTTP ${res.status}`;
      } else {
        throw new Error(
          `upstream HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`,
        );
      }
    } catch (error) {
      if (error.message.startsWith("upstream HTTP")) throw error;
      retryable = error.cause?.code ?? error.message;
    }
    if (attempt >= MAX_ATTEMPTS)
      throw new Error(
        `upstream failed after ${attempt} attempts: ${retryable}`,
      );
    stats.retries += 1;
    console.error(`retry ${attempt} after ${retryable}`);
    await sleep(500 * 2 ** (attempt - 1));
  }
};

const handle = async (requests) => {
  const answers = new Map();
  const pending = [];
  for (const req of requests) {
    stats.requests += 1;
    if (!READ_METHODS.has(req.method)) {
      stats.rejected += 1;
      console.error(`rejected ${req.method}`);
      answers.set(req, {
        jsonrpc: "2.0",
        id: req.id,
        error: {
          code: -32601,
          message: `rpc-retry-proxy: ${req.method} is not forwarded`,
        },
      });
    } else if (isPinned(req) && cache.has(cacheKey(req))) {
      stats.cacheHits += 1;
      answers.set(req, { ...cache.get(cacheKey(req)), id: req.id });
    } else {
      pending.push(req);
    }
  }
  if (pending.length > 0) {
    const tagged = pending.map((req, i) => ({
      jsonrpc: "2.0",
      id: i + 1,
      method: req.method,
      params: req.params ?? [],
    }));
    const body = await upstream(tagged.length === 1 ? tagged[0] : tagged);
    const byId = new Map(
      (Array.isArray(body) ? body : [body]).map((r) => [r.id, r]),
    );
    pending.forEach((req, i) => {
      const r = byId.get(i + 1) ?? {
        error: {
          code: -32603,
          message: "rpc-retry-proxy: missing response in upstream batch",
        },
      };
      const answer = {
        jsonrpc: "2.0",
        id: req.id,
        ...(r.error ? { error: r.error } : { result: r.result }),
      };
      if (!r.error && isPinned(req)) cache.set(cacheKey(req), answer);
      answers.set(req, answer);
    });
  }
  return requests.map((req) => answers.get(req));
};

createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  try {
    const parsed = JSON.parse(raw);
    const out = await handle(Array.isArray(parsed) ? parsed : [parsed]);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(Array.isArray(parsed) ? out : out[0]));
  } catch (error) {
    console.error(`request failed: ${error.message}`);
    res.writeHead(502, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32603, message: error.message },
      }),
    );
  }
}).listen(PORT, "127.0.0.1", () =>
  console.error(`rpc-retry-proxy on http://127.0.0.1:${PORT} -> ${UPSTREAM}`),
);

setInterval(
  () => console.error(`stats ${JSON.stringify(stats)} cache ${cache.size}`),
  30_000,
).unref();
