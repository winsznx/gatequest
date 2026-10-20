/**
 * chain-rpc.mjs: the read-only JSON-RPC client the pin scripts share, and how they write what they
 * read. It sends whatever methods its caller asks for, so each script names the read methods it
 * uses; nothing here signs or broadcasts a transaction or holds a key.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

// @gatequest/content has no viem dependency of its own. Borrowing the copy @gatequest/tapeout pins
// keeps every call encoded exactly as the app's reader encodes it.
export const viem = createRequire(import.meta.resolve("@gatequest/tapeout"))(
  "viem",
);

export const REPO_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

const MAX_ATTEMPTS = 6;
const REQUEST_TIMEOUT_MS = 30_000;
const REQUEST_GAP_MS = 150;
const RETRY_HTTP_STATUS = new Set([429, 500, 502, 503, 504]);
/** Rate-limit and request-limit codes some X Layer nodes answer with. */
const RETRY_RPC_CODES = new Set([-32016, -32005]);
const LINE_WIDTH = 80;

const multicall3Abi = viem.parseAbi([
  "struct Call3 { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call3[] calls) payable returns (Result[] returnData)",
  "function getBlockNumber() view returns (uint256 blockNumber)",
]);

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class RpcError extends Error {
  constructor(message, { transient = false, retryAfterMs, code } = {}) {
    super(message);
    this.name = "RpcError";
    this.transient = transient;
    this.retryAfterMs = retryAfterMs;
    this.code = code;
  }
}

/** A check that failed; the run is reported and nothing is written to the generated files. */
export class PinError extends Error {
  name = "PinError";
}

/**
 * Sequential JSON-RPC with pacing, exponential backoff on transient failures (HTTP 429/5xx,
 * JSON-RPC -32016/-32005, network errors) and fallback endpoints. Every request is kept, with its
 * failures, for the evidence file. Only public https endpoints are used: an anvil fork of X Layer
 * answers eth_chainId with 196 too, and nothing read from one may be pinned as X Layer's.
 */
export class RpcClient {
  requests = [];
  #urls;
  #chainId;
  #userAgent;
  #log;
  #checkedUrls = new Set();
  #nextStart = 0;

  constructor({ urls, chainId, userAgent, log }) {
    for (const url of urls) assertPublicEndpoint(url);
    this.#urls = urls;
    this.#chainId = chainId;
    this.#userAgent = userAgent;
    this.#log = log;
  }

  urlsUsed() {
    return [
      ...new Set(
        this.requests.filter((entry) => entry.ok).map((entry) => entry.url),
      ),
    ];
  }

  async call(method, params, purpose) {
    let lastError;
    for (const url of this.#urls) {
      try {
        await this.#checkChain(url);
        return await this.#send(url, method, params, purpose);
      } catch (error) {
        if (!(error instanceof RpcError) || !error.transient) throw error;
        lastError = error;
        this.#log(`${new URL(url).host} keeps failing: ${error.message}`);
      }
    }
    throw lastError;
  }

  async #checkChain(url) {
    if (this.#checkedUrls.has(url)) return;
    const { result } = await this.#send(url, "eth_chainId", [], "chain check");
    const chainId = Number(BigInt(result));
    if (chainId !== this.#chainId) {
      throw new RpcError(
        `${url} serves chain ${chainId}, not X Layer (${this.#chainId})`,
      );
    }
    this.#checkedUrls.add(url);
  }

  async #send(url, method, params, purpose) {
    const entry = {
      seq: this.requests.length + 1,
      url,
      method,
      params,
      purpose,
      attempts: 0,
      failures: [],
      ok: false,
      latencyMs: null,
      result: null,
    };
    this.requests.push(entry);
    for (;;) {
      entry.attempts += 1;
      await this.#pace();
      const started = performance.now();
      try {
        const result = await post(url, method, params, this.#userAgent);
        entry.latencyMs = Math.round(performance.now() - started);
        entry.ok = true;
        entry.result = result;
        return { result, seq: entry.seq };
      } catch (error) {
        const failure =
          error instanceof RpcError ? error : new RpcError(String(error));
        entry.failures.push({
          attempt: entry.attempts,
          error: failure.message,
        });
        if (!failure.transient || entry.attempts >= MAX_ATTEMPTS) throw failure;
        const wait = failure.retryAfterMs ?? backoff(entry.attempts);
        this.#log(
          `${method} via ${new URL(url).host}: ${failure.message}; retry ${entry.attempts} in ${wait} ms`,
        );
        await sleep(wait);
      }
    }
  }

  async #pace() {
    const now = Date.now();
    const start = Math.max(now, this.#nextStart);
    this.#nextStart = start + REQUEST_GAP_MS;
    if (start > now) await sleep(start - now);
  }
}

/** Refuses a URL that is not https or names a loopback or private-network host. */
function assertPublicEndpoint(url) {
  const { protocol, hostname } = new URL(url);
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const octets = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  const first = Number(octets?.[1]);
  const second = Number(octets?.[2]);
  const local =
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "::1" ||
    /^f[cd][0-9a-f]{2}:/.test(host) ||
    host.startsWith("fe80:") ||
    (octets !== null &&
      (first === 127 ||
        first === 10 ||
        first === 0 ||
        (first === 172 && second >= 16 && second <= 31) ||
        (first === 192 && second === 168) ||
        (first === 169 && second === 254)));
  if (protocol !== "https:" || local) {
    throw new RpcError(
      `${url} is not a public https endpoint. A local fork answers as chain 196 too, so only X Layer's public RPCs are read.`,
    );
  }
}

async function post(url, method, params, userAgent) {
  let response;
  let body;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": userAgent },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    body = await response.text();
  } catch (error) {
    throw new RpcError(`${method}: ${errorText(error)}`, { transient: true });
  }
  if (!response.ok) {
    const retryAfter = Number(response.headers.get("retry-after"));
    throw new RpcError(`${method}: HTTP ${response.status} ${snippet(body)}`, {
      transient: RETRY_HTTP_STATUS.has(response.status),
      retryAfterMs:
        Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter * 1000, 30_000)
          : undefined,
    });
  }
  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    // CDN error pages arrive with HTTP 200 now and then; they pass if asked again.
    throw new RpcError(`${method}: not JSON: ${snippet(body)}`, {
      transient: true,
    });
  }
  if (payload?.error) {
    const { code, message } = payload.error;
    throw new RpcError(`${method}: ${message} (code ${code})`, {
      transient:
        RETRY_RPC_CODES.has(code) ||
        /rate limit|too many requests/i.test(String(message)),
      code,
    });
  }
  if (
    payload === null ||
    typeof payload !== "object" ||
    !("result" in payload)
  ) {
    throw new RpcError(`${method}: response has neither result nor error`, {
      transient: true,
    });
  }
  return payload.result;
}

function backoff(attempt) {
  return (
    Math.min(16_000, 500 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 250)
  );
}

function snippet(body) {
  const text = body.replace(/\s+/g, " ").trim();
  return text.length > 160 ? `${text.slice(0, 160)}...` : text;
}

export function errorText(error) {
  if (!(error instanceof Error)) return String(error);
  return error.cause instanceof Error
    ? `${error.message} (${error.cause.message})`
    : error.message;
}

/**
 * One aggregate3 eth_call at `block`, with Multicall3.getBlockNumber() first to prove the node ran
 * it there. Calls may fail individually (allowFailure); callers check each read.
 */
export async function aggregate(rpc, multicall3, block, calls, purpose) {
  const encoded = [
    {
      label: "block",
      target: multicall3,
      abi: multicall3Abi,
      functionName: "getBlockNumber",
    },
    ...calls,
  ].map((call) => ({
    ...call,
    callData: viem.encodeFunctionData({
      abi: call.abi,
      functionName: call.functionName,
      args: call.args,
    }),
  }));
  const data = viem.encodeFunctionData({
    abi: multicall3Abi,
    functionName: "aggregate3",
    args: [
      encoded.map(({ target, callData }) => ({
        target,
        allowFailure: true,
        callData,
      })),
    ],
  });
  const { result, seq } = await rpc.call(
    "eth_call",
    [{ to: multicall3, data }, viem.toHex(block)],
    purpose,
  );
  const results = viem.decodeFunctionResult({
    abi: multicall3Abi,
    functionName: "aggregate3",
    data: result,
  });
  if (results.length !== encoded.length) {
    throw new PinError(
      `aggregate3 returned ${results.length} results for ${encoded.length} calls`,
    );
  }
  const reads = encoded.map((call, i) => {
    const { success, returnData } = results[i];
    return {
      label: call.label,
      request: seq,
      target: call.target,
      call: `${call.functionName}(${(call.args ?? []).map(String).join(", ")})`,
      calldata: call.callData,
      success,
      returnData,
      value:
        success && returnData !== "0x"
          ? viem.decodeFunctionResult({
              abi: call.abi,
              functionName: call.functionName,
              data: returnData,
            })
          : undefined,
    };
  });
  const [blockRead, ...rest] = reads;
  if (readValue(blockRead) !== block) {
    throw new PinError(
      `the node ran request ${seq} at block ${blockRead.value}, not at the pinned block ${block}`,
    );
  }
  return rest;
}

export function readValue(read) {
  if (!read.success || read.value === undefined) {
    throw new PinError(
      `${read.call} on ${read.target} failed at the pinned block (return data ${read.returnData})`,
    );
  }
  return read.value;
}

/** head - confirmations, or `block` when one is given; with its hash and timestamp. */
export async function pinBlock(rpc, { confirmations, block }) {
  const head = BigInt(
    (await rpc.call("eth_blockNumber", [], "chain head")).result,
  );
  const number = block === undefined ? head - confirmations : BigInt(block);
  if (number < 1n || number > head) {
    throw new PinError(`cannot pin block ${number}; the head is ${head}`);
  }
  const read = await readBlock(rpc, number, "pinned block");
  return { number, head, ...read };
}

export async function readBlock(rpc, number, purpose) {
  const { result } = await rpc.call(
    "eth_getBlockByNumber",
    [viem.toHex(number), false],
    purpose,
  );
  if (result === null || BigInt(result.number) !== number) {
    throw new PinError(`block ${number} is not available`);
  }
  return {
    hash: result.hash,
    timestamp: new Date(Number(BigInt(result.timestamp)) * 1000).toISOString(),
  };
}

/** Mirrors Biome's JSON style (objects expanded, arrays inline when they fit) so `biome check` passes as written. */
export function formatJson(value) {
  return `${formatValue(value, 0, 0, 0)}\n`;
}

function formatValue(value, depth, prefixWidth, suffixWidth) {
  const indent = "  ".repeat(depth);
  const inner = "  ".repeat(depth + 1);
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const flat = value.every(
      (item) =>
        item === null || typeof item !== "object" || Array.isArray(item),
    )
      ? inline(value)
      : undefined;
    if (
      flat !== undefined &&
      prefixWidth + flat.length + suffixWidth <= LINE_WIDTH
    ) {
      return flat;
    }
    const items = value.map(
      (item, i) =>
        `${inner}${formatValue(item, depth + 1, inner.length, i < value.length - 1 ? 1 : 0)}`,
    );
    return `[\n${items.join(",\n")}\n${indent}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value);
    if (entries.length === 0) return "{}";
    const lines = entries.map(([key, item], i) => {
      const prefix = `${inner}${JSON.stringify(key)}: `;
      return `${prefix}${formatValue(item, depth + 1, prefix.length, i < entries.length - 1 ? 1 : 0)}`;
    });
    return `{\n${lines.join(",\n")}\n${indent}}`;
  }
  return JSON.stringify(value);
}

function inline(value) {
  if (!Array.isArray(value)) return JSON.stringify(value);
  return `[${value.map(inline).join(", ")}]`;
}

export function evidenceJson(value) {
  return `${JSON.stringify(value, (_, item) => (typeof item === "bigint" ? item.toString() : item), 2)}\n`;
}

export async function writeRepoFile(relative, text) {
  const file = path.join(REPO_DIR, relative);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
  return relative;
}
