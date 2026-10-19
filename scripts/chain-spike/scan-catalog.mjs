/**
 * scan-catalog.mjs: read-only scanner for the TapeOut catalog on X Layer mainnet (chain 196).
 *
 * USAGE
 *   cd scripts/chain-spike && pnpm install && node scan-catalog.mjs
 *
 *   Optional environment overrides:
 *     XLAYER_RPC        archive RPC used for every state read (default https://rpc.xlayer.tech)
 *     PIN_BLOCK         block number every read is pinned to (default: head - 5 at start)
 *     LOG_RPCS          comma-separated eth_getLogs endpoints tried for TapedOut authors
 *     LOG_MIN_SPAN      smallest eth_getLogs block range worth scanning with (default 10000)
 *     NETLIST_BODY_MAX  largest netlist body fetched, in bytes (default 16384)
 *     TARGETED_AUTHOR_MAX  key circuits whose author is located by bisection when no wide log scan covers them (default 40)
 *     SKIP_AUTHORS=1    skip the TapedOut / CPUCreated log scan
 *     SKIP_RPC_SURVEY=1 skip the public RPC survey (latency, archive, gas cap, logs cap, CORS)
 *     OUT_DIR           output directory (default <repo>/internal/research)
 *     RENDER_ONLY=1     rebuild chain-catalog-summary.md from an existing chain-catalog.json, no network
 *
 * WHAT IT READS
 *   It only uses eth_chainId, eth_blockNumber, eth_getBlockByNumber, eth_getCode, eth_getStorageAt,
 *   eth_call, eth_getLogs and web3_clientVersion. It never signs or sends a transaction and holds no key.
 *   1. internal/research/tap02-vectors.json: the local TAP-02 decoder/evaluator must pass these first.
 *   2. Factory 0x1f09...0761: cpuCount(), cpuAt(i), fee/owner/seal views, EIP-1967 implementation slot.
 *   3. Every processor (circuits contract): name(), symbol(), nextId(), transistors(), TAPEOUT_FEE();
 *      its transistors contract: creator(), mintPrice(), protocolFee(), supplyCap(), minted(),
 *      cpuName(), cpuSymbol().
 *   4. Every circuit: circuitInfo(id), ownerOf(id); netlist byte lengths through a deployless probe
 *      (NetlistLengths.sol, executed inside eth_call with no `to`); netlist(id) bodies up to 16 KB.
 *   5. eval(id, inputs) on every input of combinational circuits with nIn <= 4, nOut <= 2 and
 *      flattened gateCount <= 4000, compared with the local evaluator (REF children resolved recursively).
 *   6. Public X Layer RPCs (chainlist.org plus TapeOut's /rpc-xlayer): chainId, head, 5 timed eval calls,
 *      archive depth, eth_call gas cap, eth_getLogs range cap, and CORS (curl preflight + POST).
 *   7. Authors: TapedOut / CPUCreated logs from the factory deploy block if some endpoint serves eth_getLogs
 *      ranges >= LOG_MIN_SPAN (spot-checked against the main RPC). Key circuits still without an author
 *      (cross-owner REF parents/children, top AND/XOR picks) are located by bisecting nextId() on archive
 *      state and reading their TapedOut log from the main RPC inside its 100-block eth_getLogs cap.
 *   All state reads use one pinned block number. Bulk reads go through Multicall3 aggregate3 with
 *   allowFailure = true. At most 4 requests are in flight per endpoint, spaced to <= 8 per second, with
 *   exponential backoff on 429 / 5xx / rate-limit errors. Requests carry a descriptive user-agent because
 *   one public endpoint refuses Node's default one.
 *
 * OUTPUTS
 *   internal/research/chain-catalog.json and internal/research/chain-catalog-summary.md
 *   (xcheck-reference.py re-derives every truth table from the JSON with the TAP-02 Python reference.)
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import {
  bytesToHex,
  concatHex,
  decodeAbiParameters,
  decodeFunctionResult,
  encodeAbiParameters,
  encodeFunctionData,
  formatEther,
  getAddress,
  hexToBytes,
  parseAbi,
  toEventSelector,
  toHex,
} from "viem";

// ---------------------------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------------------------

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../..");
const OUT_DIR = process.env.OUT_DIR
  ? path.resolve(process.env.OUT_DIR)
  : path.join(REPO, "internal/research");
const VECTORS_PATH = path.join(REPO, "internal/research/tap02-vectors.json");
const MAIN_RPC = process.env.XLAYER_RPC ?? "https://rpc.xlayer.tech";
const SKIP_AUTHORS = process.env.SKIP_AUTHORS === "1";
const SKIP_RPC_SURVEY = process.env.SKIP_RPC_SURVEY === "1";
const LOG_MIN_SPAN = Number(process.env.LOG_MIN_SPAN ?? 10_000);
const TARGETED_AUTHOR_MAX = Number(process.env.TARGETED_AUTHOR_MAX ?? 40);

const CHAIN_ID = 196;
const FACTORY = getAddress("0x1f09daefa827f02cbb40967cc91b259763760761");
const FACTORY_DEPLOY_BLOCK = 70_995_047n; // first block with factory code; re-verified on every run
const MULTICALL3 = getAddress("0xcA11bde05977b3631167028862bE2a173976CA11");
const PROTOCOL_WALLET = getAddress(
  "0x571d447f4f24688eC35Ccf07f1D6993655F6aF15",
);
const EIP1967_IMPL_SLOT =
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
const REFERENCE_XOR = {
  cpu: getAddress("0x839bdD6fa7A66416A609A735e11DE5411B98574e"),
  id: 1n,
};

const NETLIST_BODY_MAX = Number(process.env.NETLIST_BODY_MAX ?? 16 * 1024);
const TT_MAX_IN = 4;
const TT_MAX_OUT = 2;
const TT_MAX_GATES = 4000;
const MAX_REF_DEPTH = 64;
const ORIGIN = "https://gatequest.example";
// Node's default user-agent ("node") is refused with HTTP 403 by at least one public X Layer RPC (nodeflare).
const USER_AGENT = "gatequest-chain-spike/0.1 (read-only catalog scan)";
const JSON_HEADERS = {
  "content-type": "application/json",
  "user-agent": USER_AGENT,
};

const LOG_RPC_CANDIDATES = (
  process.env.LOG_RPCS ??
  "https://rpc.nodeflare.app/xlayer/public,https://xlayer.drpc.org,https://tapeout.net/rpc-xlayer,https://xlayer-mainnet.rpc.sentio.xyz,https://196.rpc.thirdweb.com"
)
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

// Fallback list when chainlist.org cannot be fetched (captured from chainlist.org/rpcs.json on 2026-10-18).
const STATIC_SURVEY_RPCS = [
  "https://rpc.xlayer.tech",
  "https://xlayerrpc.okx.com",
  "https://lb.routeme.sh/rpc/evm/196",
  "https://rpc.nodeflare.app/xlayer/public",
  "https://endpoints.omniatech.io/v1/xlayer/mainnet/public",
  "https://xlayer.drpc.org",
  "https://rpc.ankr.com/xlayer",
  "https://xlayer-mainnet.rpc.sentio.xyz",
  "https://196.rpc.thirdweb.com",
];
const TAPEOUT_LOG_NODE = "https://tapeout.net/rpc-xlayer";

const TAPED_OUT_TOPIC = toEventSelector(
  "TapedOut(uint256,address,uint32,uint32)",
);
const CPU_CREATED_TOPIC = toEventSelector(
  "CPUCreated(address,address,address,string,uint256,uint256)",
);

// solc 0.8.28 --optimize --evm-version paris --bin NetlistLengths.sol (source next to this script)
const NETLIST_LENGTHS_INITCODE =
  "0x608060405234801561001057600080fd5b506040516103ba3803806103ba83398101604081905261002f91610289565b8151815181146100775760405162461bcd60e51b815260206004820152600f60248201526e0d8cadccee8d040dad2e6dac2e8c6d608b1b604482015260640160405180910390fd5b6000816001600160401b03811115610091576100916101b3565b6040519080825280602002602001820160405280156100ba578160200160208202803683370190505b50905060005b828110156101865760008582815181106100dc576100dc610360565b6020026020010151905060008583815181106100fa576100fa610360565b6020026020010151905060006000199050604051633fc4be5660e01b8152826004820152600080602483875afa1561015857603f3d11156101585760406000823e60208101518060403d03101560208351141615610156578092505b505b508085858151811061016c5761016c610360565b6020026020010181815250505050508060010190506100c0565b5060008160405160200161019a9190610376565b6040516020818303038152906040529050805160208201f35b634e487b7160e01b600052604160045260246000fd5b604051601f8201601f191681016001600160401b03811182821017156101f1576101f16101b3565b604052919050565b60006001600160401b03821115610212576102126101b3565b5060051b60200190565b600082601f83011261022d57600080fd5b815161024061023b826101f9565b6101c9565b8082825260208201915060208360051b86010192508583111561026257600080fd5b602085015b8381101561027f578051835260209283019201610267565b5095945050505050565b6000806040838503121561029c57600080fd5b82516001600160401b038111156102b257600080fd5b8301601f810185136102c357600080fd5b80516102d161023b826101f9565b8082825260208201915060208360051b8501019250878311156102f357600080fd5b6020840193505b8284101561032a5783516001600160a01b038116811461031957600080fd5b8252602093840193909101906102fa565b6020870151909550925050506001600160401b0381111561034a57600080fd5b6103568582860161021c565b9150509250929050565b634e487b7160e01b600052603260045260246000fd5b602080825282518282018190526000918401906040840190835b818110156103ae578351835260209384019390920191600101610390565b50909594505050505056fe";
// GAS PUSH1 0 MSTORE PUSH1 32 PUSH1 0 RETURN: returns the gas left at the first opcode.
const GAS_PROBE_INITCODE = "0x5a60005260206000f3";

const factoryAbi = parseAbi([
  "function cpuCount() view returns (uint256)",
  "function cpuAt(uint256 i) view returns (address)",
  "function deployFee() view returns (uint256)",
  "function protocolFee() view returns (uint256)",
  "function owner() view returns (address)",
  "function protocolWallet() view returns (address)",
  "function isSealed() view returns (bool)",
  "function circuitBeacon() view returns (address)",
  "function transistorBeacon() view returns (address)",
]);
const circuitsAbi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function nextId() view returns (uint256)",
  "function transistors() view returns (address)",
  "function TAPEOUT_FEE() view returns (uint256)",
  "function circuitInfo(uint256 id) view returns (uint32 nIn, uint32 nOut, uint32 nState, uint32 gateCount)",
  "function netlist(uint256 id) view returns (bytes)",
  "function eval(uint256 id, bytes inputs) view returns (bytes)",
  "function ownerOf(uint256 id) view returns (address)",
]);
const transistorsAbi = parseAbi([
  "function creator() view returns (address)",
  "function mintPrice() view returns (uint256)",
  "function protocolFee() view returns (uint256)",
  "function supplyCap() view returns (uint256)",
  "function minted() view returns (uint256)",
  "function cpuName() view returns (string)",
  "function cpuSymbol() view returns (string)",
]);
const multicall3Abi = parseAbi([
  "struct Call3 { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call3[] calls) payable returns (Result[] returnData)",
]);

// ---------------------------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------------------------

const T0 = performance.now();
const log = (stage, msg) =>
  console.log(
    `[${((performance.now() - T0) / 1000).toFixed(1).padStart(6)}s] ${stage.padEnd(9)} ${msg}`,
  );
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const range = (n) => Array.from({ length: n }, (_, i) => i);
const keyOf = (cpu, id) => `${cpu.toLowerCase()}:${BigInt(id)}`;
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length === 0 ? null : s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const errMsg = (e) =>
  (e instanceof Error ? e.message : String(e)).slice(0, 300);

function revertReason(data) {
  if (!data || data === "0x") return "reverted without data";
  try {
    if (data.startsWith("0x08c379a0"))
      return decodeAbiParameters(
        [{ type: "string" }],
        `0x${data.slice(10)}`,
      )[0];
    if (data.startsWith("0x4e487b71"))
      return `panic 0x${BigInt(`0x${data.slice(10)}`).toString(16)}`;
  } catch {
    return `undecodable revert ${data.slice(0, 74)}`;
  }
  return `custom error ${data.slice(0, 10)}`;
}

// ---------------------------------------------------------------------------------------------
// JSON-RPC transport: bounded concurrency, request spacing, exponential backoff.
// ---------------------------------------------------------------------------------------------

class RpcError extends Error {
  constructor(message, { kind, code, data, status } = {}) {
    super(message);
    this.kind = kind; // 'revert' | 'rpc' | 'http' | 'network'
    this.code = code;
    this.data = data;
    this.status = status;
  }
}

const RETRYABLE_RPC =
  /rate.?limit|too many|capacity|try again|temporar|busy|timeout|timed out|overload|unavailable|internal error|header not found/i;
const NON_RETRYABLE_RPC =
  /revert|block range|range greater|max block range|ranges over|exceeds max|range too large|out of gas|invalid|not supported|limited to/i;

class JsonRpc {
  constructor(
    url,
    {
      maxInFlight = 4,
      minIntervalMs = 125,
      timeoutMs = 45_000,
      maxRetries = 6,
    } = {},
  ) {
    this.url = url;
    this.maxInFlight = maxInFlight;
    this.minIntervalMs = minIntervalMs;
    this.timeoutMs = timeoutMs;
    this.maxRetries = maxRetries;
    this.inFlight = 0;
    this.waiters = [];
    this.nextStart = 0;
    this.id = 0;
    this.stats = {
      requests: 0,
      retries: 0,
      failures: 0,
      bytes: 0,
      byMethod: {},
    };
  }

  async acquire() {
    if (this.inFlight >= this.maxInFlight)
      await new Promise((r) => this.waiters.push(r));
    this.inFlight += 1;
    const now = Date.now();
    const start = Math.max(now, this.nextStart);
    this.nextStart = start + this.minIntervalMs;
    if (start > now) await sleep(start - now);
  }

  release() {
    this.inFlight -= 1;
    this.waiters.shift()?.();
  }

  async request(method, params) {
    let lastErr;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      if (attempt > 0) {
        this.stats.retries += 1;
        const wait =
          lastErr?.retryAfterMs ??
          Math.min(30_000, 500 * 2 ** (attempt - 1)) +
            Math.floor(Math.random() * 250);
        await sleep(wait);
      }
      await this.acquire();
      try {
        return await this.once(method, params);
      } catch (err) {
        lastErr = err;
        if (!this.isRetryable(err)) break;
        if (attempt < this.maxRetries)
          log(
            "retry",
            `${new URL(this.url).host} ${err.message.slice(0, 140)}`,
          );
      } finally {
        this.release();
      }
    }
    this.stats.failures += 1;
    throw lastErr;
  }

  isRetryable(err) {
    if (err.kind === "network") return true;
    if (err.kind === "http")
      return err.status === 429 || err.status >= 500 || err.status === 0;
    if (err.kind === "rpc")
      return (
        RETRYABLE_RPC.test(err.message) && !NON_RETRYABLE_RPC.test(err.message)
      );
    return false;
  }

  async once(method, params) {
    this.stats.requests += 1;
    this.stats.byMethod[method] = (this.stats.byMethod[method] ?? 0) + 1;
    this.id += 1;
    let res;
    let text;
    try {
      res = await fetch(this.url, {
        method: "POST",
        headers: JSON_HEADERS,
        body: JSON.stringify({ jsonrpc: "2.0", id: this.id, method, params }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      text = await res.text();
    } catch (err) {
      throw new RpcError(`${method}: network error: ${errMsg(err)}`, {
        kind: "network",
      });
    }
    this.stats.bytes += text.length;
    if (!res.ok) {
      let detail = /^\s*</.test(text)
        ? `HTML error page (${text.length} bytes)`
        : text.slice(0, 160);
      try {
        const j = JSON.parse(text);
        const er = j.error ?? j;
        detail = typeof er === "string" ? er : (er.message ?? detail);
      } catch {
        // not JSON: keep the summary above
      }
      // Some providers answer a permanent limit (block range, gas cap) with HTTP 429; retrying cannot help.
      const permanent =
        res.status === 429 &&
        NON_RETRYABLE_RPC.test(detail) &&
        !RETRYABLE_RPC.test(detail);
      const e = new RpcError(`${method}: HTTP ${res.status}: ${detail}`, {
        kind: permanent ? "rpc" : "http",
        status: res.status,
      });
      const ra = Number(res.headers.get("retry-after"));
      if (Number.isFinite(ra) && ra > 0)
        e.retryAfterMs = Math.min(60_000, ra * 1000);
      throw e;
    }
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      throw new RpcError(
        `${method}: non-JSON response: ${text.slice(0, 160)}`,
        { kind: "http", status: 0 },
      );
    }
    if (body.error !== undefined) {
      const er = body.error;
      const message =
        typeof er === "string" ? er : (er.message ?? JSON.stringify(er));
      const data = typeof er === "object" ? er.data : undefined;
      const isRevert =
        (typeof er === "object" && er.code === 3) || /revert/i.test(message);
      throw new RpcError(`${method}: ${message}`, {
        kind: isRevert ? "revert" : "rpc",
        code: er?.code,
        data,
      });
    }
    return body.result;
  }
}

// ---------------------------------------------------------------------------------------------
// Multicall3 batching (allowFailure = true, pinned block). Chunks by call count, estimated gas and
// estimated return size; a chunk that fails as a whole is split in half and retried.
// ---------------------------------------------------------------------------------------------

async function aggregate3(rpc, calls, blockTag) {
  const data = encodeFunctionData({
    abi: multicall3Abi,
    functionName: "aggregate3",
    args: [
      calls.map((c) => ({
        target: c.target,
        allowFailure: true,
        callData: c.callData,
      })),
    ],
  });
  const raw = await rpc.request("eth_call", [
    { to: MULTICALL3, data },
    blockTag,
  ]);
  return decodeFunctionResult({
    abi: multicall3Abi,
    functionName: "aggregate3",
    data: raw,
  });
}

function chunkCalls(
  items,
  { maxCalls = 250, maxGas = 35_000_000, maxReturn = 600_000 } = {},
) {
  const chunks = [];
  let cur = [];
  let gas = 0;
  let ret = 0;
  for (const it of items) {
    const g = it.gas ?? 30_000;
    const r = (it.ret ?? 64) + 96;
    if (
      cur.length &&
      (cur.length >= maxCalls || gas + g > maxGas || ret + r > maxReturn)
    ) {
      chunks.push(cur);
      cur = [];
      gas = 0;
      ret = 0;
    }
    cur.push(it);
    gas += g;
    ret += r;
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

async function runCalls(
  rpc,
  calls,
  blockTag,
  { label = "calls", ...opts } = {},
) {
  const results = new Array(calls.length);
  const chunks = chunkCalls(
    calls.map((c, i) => ({ ...c, i })),
    opts,
  );
  let done = 0;
  const runChunk = async (chunk) => {
    try {
      const out = await aggregate3(rpc, chunk, blockTag);
      out.forEach((r, k) => {
        results[chunk[k].i] = { success: r.success, returnData: r.returnData };
      });
    } catch (err) {
      if (chunk.length === 1) {
        results[chunk[0].i] = {
          success: false,
          returnData: "0x",
          error: errMsg(err),
        };
        return;
      }
      const mid = chunk.length >> 1;
      await runChunk(chunk.slice(0, mid));
      await runChunk(chunk.slice(mid));
    }
  };
  await Promise.all(
    chunks.map(async (chunk) => {
      await runChunk(chunk);
      done += 1;
      if (
        chunks.length > 4 &&
        (done % Math.ceil(chunks.length / 5) === 0 || done === chunks.length)
      ) {
        log(label, `${done}/${chunks.length} multicall batches`);
      }
    }),
  );
  return results;
}

function decodeResult(abi, functionName, r) {
  if (!r?.success)
    return { ok: false, error: r?.error ?? revertReason(r?.returnData) };
  try {
    return {
      ok: true,
      value: decodeFunctionResult({ abi, functionName, data: r.returnData }),
    };
  } catch (err) {
    return { ok: false, error: `decode failed: ${errMsg(err)}` };
  }
}

const enc = (abi, functionName, args = []) =>
  encodeFunctionData({ abi, functionName, args });

// ---------------------------------------------------------------------------------------------
// TAP-02 netlist decoder, well-formedness check and one-beat evaluator (written from the TAP-02
// text; error messages follow assets/tap-02/reference.py so the vector reasons compare exactly).
// ---------------------------------------------------------------------------------------------

const OP_NAND = 0x00;
const OP_LATCH = 0x01;
const OP_REF = 0x02;
const MAX_SIGNALS = 2 ** 24;
const MAX_PINS = 2 ** 16;
const MAX_GATES = 2 ** 32 - 1;

class IllFormed extends Error {}
class Unresolvable extends Error {}

function decodeNetlist(bytes, nIn) {
  let p = 0;
  let next = 2 + nIn;
  const elements = [];
  const take = (k) => {
    if (p + k > bytes.length)
      throw new IllFormed(`truncated record at byte ${p}`);
    const start = p;
    p += k;
    return start;
  };
  const u24 = () => {
    const s = take(3);
    return (bytes[s] << 16) | (bytes[s + 1] << 8) | bytes[s + 2];
  };
  while (p < bytes.length) {
    const op = bytes[take(1)];
    let el;
    if (op === OP_NAND) {
      el = { op, ins: [u24(), u24()], nOut: 1 };
    } else if (op === OP_LATCH) {
      el = { op, ins: [u24()], nOut: 1 };
    } else if (op === OP_REF) {
      const c = take(20);
      const cpu = bytesToHex(bytes.subarray(c, c + 20));
      const s = take(8);
      let id = 0n;
      for (let k = 0; k < 8; k += 1) id = (id << 8n) | BigInt(bytes[s + k]);
      const nIns = bytes[take(1)];
      const nOut = bytes[take(1)];
      const ins = [];
      for (let k = 0; k < nIns; k += 1) ins.push(u24());
      el = { op, ins, cpu, id, nOut };
    } else {
      throw new IllFormed(
        `unknown opcode 0x${op.toString(16).padStart(2, "0")} at byte ${p - 1}`,
      );
    }
    el.firstOut = next;
    next += el.nOut;
    elements.push(el);
  }
  return elements;
}

function encodeNetlist(elements) {
  const out = [];
  for (const e of elements) {
    out.push(e.op);
    if (e.op === OP_REF) {
      for (const b of hexToBytes(e.cpu)) out.push(b);
      for (let k = 7; k >= 0; k -= 1)
        out.push(Number((e.id >> BigInt(8 * k)) & 0xffn));
      out.push(e.ins.length, e.nOut);
    }
    for (const s of e.ins)
      out.push((s >> 16) & 0xff, (s >> 8) & 0xff, s & 0xff);
  }
  return Uint8Array.from(out);
}

/** Decode and check TAP-02 §3. resolve(cpu, id) returns a built child circuit, or null if it does not exist. */
function buildCircuit(bytes, nIn, nOut, resolve) {
  const elements = decodeNetlist(bytes, nIn);
  let produced = 0;
  for (const e of elements) produced += e.nOut;
  const nSignals = 2 + nIn + produced;
  if (nSignals > MAX_SIGNALS) throw new IllFormed("more than 2^24 signals");
  if (!(nIn >= 0 && nIn <= MAX_PINS && nOut >= 1 && nOut <= MAX_PINS))
    throw new IllFormed("nIn/nOut out of range");
  if (nSignals - 2 - nIn < nOut)
    throw new IllFormed("too few signals for outputs");
  const c = {
    nIn,
    nOut,
    elements,
    nSignals,
    nState: 0,
    nGates: 0,
    stateBase: [],
    depth: 0,
  };
  for (const e of elements) {
    const limit = e.op === OP_LATCH ? nSignals : e.firstOut;
    for (const s of e.ins) {
      if (s >= limit)
        throw new IllFormed(
          `signal ${s} referenced by element at ${e.firstOut} is not available`,
        );
    }
    c.stateBase.push(c.nState);
    if (e.op === OP_LATCH) {
      c.nState += 1;
    } else if (e.op === OP_REF) {
      const sub = resolve(e.cpu, e.id);
      if (!sub)
        throw new IllFormed(
          "REF target is not a circuit of a registered processor",
        );
      if (sub.nIn !== e.ins.length || sub.nOut !== e.nOut)
        throw new IllFormed("REF arity does not match the target circuit");
      if (sub.nState > MAX_SIGNALS) throw new IllFormed("REF size");
      e.sub = sub;
      c.nState += sub.nState;
      c.nGates += sub.nGates;
      c.depth = Math.max(c.depth, sub.depth + 1);
    }
  }
  for (const e of elements) if (e.op !== OP_REF) c.nGates += 1;
  if (c.nState > MAX_SIGNALS || c.nGates > MAX_GATES)
    throw new IllFormed("size overflow");
  return c;
}

/** One beat (TAP-02 §4): LATCH outputs the stored bit, REFs run on their state slice, latches sample d last. */
function beat(c, state, inputs) {
  const s = new Uint8Array(c.nSignals);
  s[1] = 1;
  for (let i = 0; i < c.nIn; i += 1) s[2 + i] = inputs[i] & 1;
  const newState = state.slice();
  let k = 2 + c.nIn;
  for (let j = 0; j < c.elements.length; j += 1) {
    const e = c.elements[j];
    if (e.op === OP_NAND) {
      s[k++] = 1 - (s[e.ins[0]] & s[e.ins[1]]);
    } else if (e.op === OP_LATCH) {
      s[k++] = state[c.stateBase[j]];
    } else {
      const base = c.stateBase[j];
      const sub = e.sub;
      const r = beat(
        sub,
        state.slice(base, base + sub.nState),
        e.ins.map((x) => s[x]),
      );
      for (let q = 0; q < sub.nState; q += 1)
        newState[base + q] = r.newState[q];
      for (const o of r.outputs) s[k++] = o;
    }
  }
  for (let j = 0; j < c.elements.length; j += 1) {
    const e = c.elements[j];
    if (e.op === OP_LATCH) newState[c.stateBase[j]] = s[e.ins[0]];
  }
  return { newState, outputs: Array.from(s.subarray(c.nSignals - c.nOut)) };
}

function pack(bits) {
  const out = new Uint8Array((bits.length + 7) >> 3);
  bits.forEach((v, i) => {
    if (v) out[i >> 3] |= 1 << (i & 7);
  });
  return out;
}

function unpack(bytes, n) {
  const bits = new Array(n);
  for (let i = 0; i < n; i += 1)
    bits[i] = i >> 3 < bytes.length ? (bytes[i >> 3] >> (i & 7)) & 1 : 0;
  return bits;
}

const hexBody = (bytes) => bytesToHex(bytes).slice(2);
const fromHexBody = (h) => hexToBytes(`0x${h ?? ""}`);

function validateVectors(vectors) {
  const resolverFor = (refs) => {
    const built = new Map();
    const resolve = (cpu, id) => {
      const k = keyOf(cpu, id);
      if (built.has(k)) return built.get(k);
      const r = refs.find((x) => keyOf(x.cpu, x.id) === k);
      if (!r) return null;
      const c = buildCircuit(hexToBytes(r.netlist), r.nIn, r.nOut, resolve);
      built.set(k, c);
      return c;
    };
    return resolve;
  };
  const report = {
    valid: { pass: 0, total: 0, rows: 0, rowsPass: 0 },
    illFormed: { rejected: 0, exactReason: 0, total: 0 },
    packing: { pass: 0, total: 0 },
    failures: [],
  };
  let nandCircuit = null;
  for (const v of vectors.valid) {
    report.valid.total += 1;
    let ok = true;
    try {
      const c = buildCircuit(
        hexToBytes(v.netlist),
        v.nIn,
        v.nOut,
        resolverFor(v.refs ?? []),
      );
      if (c.nState !== v.nState) {
        ok = false;
        report.failures.push(`${v.name}: nState ${c.nState} != ${v.nState}`);
      }
      if (v.name === "nand") nandCircuit = c;
      for (const row of v.truthTable ?? []) {
        report.valid.rows += 1;
        const out = hexBody(
          pack(
            beat(
              c,
              new Array(c.nState).fill(0),
              unpack(fromHexBody(row.inputs), c.nIn),
            ).outputs,
          ),
        );
        if (out === row.outputs) report.valid.rowsPass += 1;
        else {
          ok = false;
          report.failures.push(
            `${v.name}: inputs ${row.inputs} -> ${out}, expected ${row.outputs}`,
          );
        }
      }
      for (const b of v.beats ?? []) {
        report.valid.rows += 1;
        const r = beat(
          c,
          unpack(fromHexBody(b.state), c.nState),
          unpack(fromHexBody(b.inputs), c.nIn),
        );
        const ns = hexBody(pack(r.newState));
        const out = hexBody(pack(r.outputs));
        if (ns === b.newState && out === b.outputs) report.valid.rowsPass += 1;
        else {
          ok = false;
          report.failures.push(
            `${v.name}: beat state ${b.state} in ${b.inputs} -> (${ns}, ${out}), expected (${b.newState}, ${b.outputs})`,
          );
        }
      }
    } catch (err) {
      ok = false;
      report.failures.push(`${v.name}: threw ${errMsg(err)}`);
    }
    if (ok) report.valid.pass += 1;
  }
  for (const v of vectors.illFormed) {
    report.illFormed.total += 1;
    try {
      buildCircuit(
        hexToBytes(v.netlist),
        v.nIn,
        v.nOut,
        resolverFor(v.refs ?? []),
      );
      report.failures.push(`${v.name}: accepted an ill-formed netlist`);
    } catch (err) {
      if (err instanceof IllFormed) {
        report.illFormed.rejected += 1;
        if (err.message === v.reason) report.illFormed.exactReason += 1;
        else
          report.failures.push(
            `${v.name}: rejected with "${err.message}", reference says "${v.reason}"`,
          );
      } else {
        report.failures.push(`${v.name}: unexpected error ${errMsg(err)}`);
      }
    }
  }
  for (const pc of vectors.packingEdgeCases?.cases ?? []) {
    report.packing.total += 1;
    const out = nandCircuit
      ? hexBody(
          pack(
            beat(nandCircuit, [], unpack(fromHexBody(pc.inputs), 2)).outputs,
          ),
        )
      : null;
    if (out === pc.outputs) report.packing.pass += 1;
    else
      report.failures.push(
        `packing "${pc.case}": ${pc.inputs} -> ${out}, expected ${pc.outputs}`,
      );
  }
  report.ok =
    report.valid.pass === report.valid.total &&
    report.illFormed.exactReason === report.illFormed.total &&
    report.packing.pass === report.packing.total;
  return report;
}

// ---------------------------------------------------------------------------------------------
// Truth-table function names. Row i packs input j as bit j of i (LSB-first, TAP-02 §5).
// ---------------------------------------------------------------------------------------------

const FN_NAMES = {
  1: { 10: "NOT", "01": "BUF", "00": "CONST0", 11: "CONST1" },
  2: {
    "0001": "AND",
    "0111": "OR",
    1110: "NAND",
    1000: "NOR",
    "0110": "XOR",
    1001: "XNOR",
    "0000": "CONST0",
    1111: "CONST1",
    "0101": "A",
    "0011": "B",
    1010: "NOT A",
    1100: "NOT B",
    "0100": "A AND NOT B",
    "0010": "NOT A AND B",
    1101: "A OR NOT B",
    1011: "NOT A OR B",
  },
  3: {
    "01101001": "XOR3",
    10010110: "XNOR3",
    "00010111": "MAJ",
    "00000001": "AND3",
    "01111111": "OR3",
    11111110: "NAND3",
    10000000: "NOR3",
    "01010011": "MUX(sel=in2)",
  },
};

function outputColumns(rowsHex, nIn, nOut) {
  const cols = [];
  for (let j = 0; j < nOut; j += 1) {
    let bits = "";
    for (let i = 0; i < 2 ** nIn; i += 1)
      bits += unpack(fromHexBody(rowsHex[i]), nOut)[j];
    cols.push(bits);
  }
  return cols;
}

const nameColumn = (bits, nIn) => FN_NAMES[nIn]?.[bits] ?? `f=${bits}`;

// ---------------------------------------------------------------------------------------------
// Stages
// ---------------------------------------------------------------------------------------------

async function pinBlock(rpc) {
  const chainId = Number(await rpc.request("eth_chainId", []));
  if (chainId !== CHAIN_ID)
    throw new Error(
      `${rpc.url} reports chainId ${chainId}, expected ${CHAIN_ID}`,
    );
  const head = BigInt(await rpc.request("eth_blockNumber", []));
  const pinned = process.env.PIN_BLOCK
    ? BigInt(process.env.PIN_BLOCK)
    : head - 5n;
  const block = await rpc.request("eth_getBlockByNumber", [
    toHex(pinned),
    false,
  ]);
  return {
    chainId,
    headAtStart: head,
    number: pinned,
    tag: toHex(pinned),
    hash: block.hash,
    timestamp: new Date(Number(BigInt(block.timestamp)) * 1000).toISOString(),
    gasLimit: BigInt(block.gasLimit),
  };
}

async function readFactory(rpc, tag) {
  const fns = [
    "cpuCount",
    "deployFee",
    "protocolFee",
    "owner",
    "protocolWallet",
    "isSealed",
    "circuitBeacon",
    "transistorBeacon",
  ];
  const res = await runCalls(
    rpc,
    fns.map((fn) => ({ target: FACTORY, callData: enc(factoryAbi, fn) })),
    tag,
    { label: "factory" },
  );
  const reads = {};
  fns.forEach((fn, i) => {
    reads[fn] = decodeResult(factoryAbi, fn, res[i]);
  });
  const slot = await rpc.request("eth_getStorageAt", [
    FACTORY,
    EIP1967_IMPL_SLOT,
    tag,
  ]);
  const [codeBefore, codeAt] = await Promise.all([
    rpc.request("eth_getCode", [FACTORY, toHex(FACTORY_DEPLOY_BLOCK - 1n)]),
    rpc.request("eth_getCode", [FACTORY, toHex(FACTORY_DEPLOY_BLOCK)]),
  ]);
  if (!reads.cpuCount.ok)
    throw new Error(`factory.cpuCount() failed: ${reads.cpuCount.error}`);
  return {
    address: FACTORY,
    implementation: getAddress(`0x${slot.slice(-40)}`),
    deployBlock: FACTORY_DEPLOY_BLOCK,
    deployBlockVerified: codeBefore === "0x" && codeAt !== "0x",
    reads,
  };
}

function tally(health, name, decoded) {
  health[name] ??= { ok: 0, failed: 0, sampleError: null };
  const h = health[name];
  if (decoded.ok) h.ok += 1;
  else {
    h.failed += 1;
    h.sampleError ??= decoded.error;
  }
}

async function readCpus(rpc, tag, cpuCount, health) {
  const atRes = await runCalls(
    rpc,
    range(cpuCount).map((i) => ({
      target: FACTORY,
      callData: enc(factoryAbi, "cpuAt", [BigInt(i)]),
    })),
    tag,
    { label: "cpuAt" },
  );
  const cpus = range(cpuCount).map((i) => {
    const d = decodeResult(factoryAbi, "cpuAt", atRes[i]);
    tally(health, "factory.cpuAt", d);
    return {
      index: i,
      circuits: d.ok ? getAddress(d.value) : null,
      errors: d.ok ? {} : { cpuAt: d.error },
    };
  });
  const live = cpus.filter((c) => c.circuits);

  const cFns = ["name", "symbol", "nextId", "transistors", "TAPEOUT_FEE"];
  const cRes = await runCalls(
    rpc,
    live.flatMap((c) =>
      cFns.map((fn) => ({
        target: c.circuits,
        callData: enc(circuitsAbi, fn),
        ret: 128,
      })),
    ),
    tag,
    { label: "cpu-meta" },
  );
  live.forEach((c, k) => {
    cFns.forEach((fn, j) => {
      const d = decodeResult(circuitsAbi, fn, cRes[k * cFns.length + j]);
      tally(health, `circuits.${fn}`, d);
      if (!d.ok) c.errors[fn] = d.error;
      const v = d.ok ? d.value : null;
      if (fn === "name") c.name = v;
      if (fn === "symbol") c.symbol = v;
      if (fn === "nextId") c.nextId = v === null ? null : Number(v);
      if (fn === "transistors")
        c.transistors = v === null ? null : getAddress(v);
      if (fn === "TAPEOUT_FEE") c.tapeoutFee = v;
    });
  });

  const tFns = [
    "creator",
    "mintPrice",
    "protocolFee",
    "supplyCap",
    "minted",
    "cpuName",
    "cpuSymbol",
  ];
  const withT = live.filter((c) => c.transistors);
  const tRes = await runCalls(
    rpc,
    withT.flatMap((c) =>
      tFns.map((fn) => ({
        target: c.transistors,
        callData: enc(transistorsAbi, fn),
        ret: 128,
      })),
    ),
    tag,
    { label: "cpu-meta" },
  );
  withT.forEach((c, k) => {
    tFns.forEach((fn, j) => {
      const d = decodeResult(transistorsAbi, fn, tRes[k * tFns.length + j]);
      tally(health, `transistors.${fn}`, d);
      if (!d.ok) c.errors[fn] = d.error;
      c[fn] = d.ok ? (fn === "creator" ? getAddress(d.value) : d.value) : null;
    });
  });
  return cpus;
}

async function readCircuits(rpc, tag, cpus, health) {
  const circuits = [];
  for (const c of cpus) {
    for (let id = 1; id <= (c.nextId ?? 0); id += 1) {
      circuits.push({ cpuIndex: c.index, cpu: c.circuits, id, errors: {} });
    }
  }
  const res = await runCalls(
    rpc,
    circuits.flatMap((x) => [
      {
        target: x.cpu,
        callData: enc(circuitsAbi, "circuitInfo", [BigInt(x.id)]),
      },
      { target: x.cpu, callData: enc(circuitsAbi, "ownerOf", [BigInt(x.id)]) },
    ]),
    tag,
    { label: "circuits" },
  );
  circuits.forEach((x, k) => {
    const info = decodeResult(circuitsAbi, "circuitInfo", res[2 * k]);
    const owner = decodeResult(circuitsAbi, "ownerOf", res[2 * k + 1]);
    tally(health, "circuits.circuitInfo", info);
    tally(health, "circuits.ownerOf", owner);
    if (info.ok) [x.nIn, x.nOut, x.nState, x.gateCount] = info.value;
    else x.errors.circuitInfo = info.error;
    x.owner = owner.ok ? getAddress(owner.value) : null;
    if (!owner.ok) x.errors.ownerOf = owner.error;
  });
  return circuits;
}

async function readNetlistLengths(rpc, tag, circuits, health) {
  const targets = circuits.filter((x) => x.nIn !== undefined);
  const lengths = new Map();
  const probe = async (batch) => {
    const args = encodeAbiParameters(
      [{ type: "address[]" }, { type: "uint256[]" }],
      [batch.map((x) => x.cpu), batch.map((x) => BigInt(x.id))],
    );
    try {
      const raw = await rpc.request("eth_call", [
        { data: concatHex([NETLIST_LENGTHS_INITCODE, args]) },
        tag,
      ]);
      const [lens] = decodeAbiParameters([{ type: "uint256[]" }], raw);
      batch.forEach((x, i) => {
        lengths.set(x, lens[i]);
      });
    } catch (err) {
      if (batch.length === 1) {
        lengths.set(batch[0], null);
        batch[0].errors.netlistLength = errMsg(err);
        return;
      }
      const mid = batch.length >> 1;
      await probe(batch.slice(0, mid));
      await probe(batch.slice(mid));
    }
  };
  const BATCH = 300;
  await Promise.all(
    range(Math.ceil(targets.length / BATCH)).map((b) =>
      probe(targets.slice(b * BATCH, (b + 1) * BATCH)),
    ),
  );
  for (const x of targets) {
    const len = lengths.get(x);
    const ok = len !== null && len !== undefined && len < 2n ** 64n;
    tally(
      health,
      "probe.netlistLength",
      ok
        ? { ok: true }
        : {
            ok: false,
            error:
              x.errors.netlistLength ?? "netlist(id) failed inside the probe",
          },
    );
    x.netlistLength = ok ? Number(len) : null;
  }
}

async function readNetlistBodies(rpc, tag, circuits, health) {
  const want = circuits.filter(
    (x) =>
      x.netlistLength !== null &&
      x.netlistLength !== undefined &&
      x.netlistLength <= NETLIST_BODY_MAX,
  );
  for (const x of circuits)
    x.netlistSkipped =
      x.netlistLength !== null &&
      x.netlistLength !== undefined &&
      x.netlistLength > NETLIST_BODY_MAX;
  const res = await runCalls(
    rpc,
    want.map((x) => ({
      target: x.cpu,
      callData: enc(circuitsAbi, "netlist", [BigInt(x.id)]),
      ret: x.netlistLength + 64,
      gas: 40_000 + x.netlistLength * 4,
    })),
    tag,
    { label: "netlists", maxReturn: 400_000 },
  );
  want.forEach((x, k) => {
    const d = decodeResult(circuitsAbi, "netlist", res[k]);
    tally(health, "circuits.netlist", d);
    if (!d.ok) {
      x.errors.netlist = d.error;
      return;
    }
    x.netlistBytes = hexToBytes(d.value);
    if (x.netlistBytes.length !== x.netlistLength)
      x.errors.netlistLength = `probe said ${x.netlistLength}, body has ${x.netlistBytes.length}`;
  });
}

function analyzeCircuits(circuits, cpuByAddr) {
  const index = new Map(circuits.map((x) => [keyOf(x.cpu, x.id), x]));
  const built = new Map();
  const building = new Set();

  const resolveKey = (key) => {
    if (built.has(key)) {
      const v = built.get(key);
      if (v instanceof Error) throw v;
      return v;
    }
    const rec = index.get(key);
    if (!rec || rec.nIn === undefined) return null;
    if (building.has(key)) throw new IllFormed(`REF cycle through ${key}`);
    if (building.size >= MAX_REF_DEPTH)
      throw new Unresolvable(`REF depth above ${MAX_REF_DEPTH}`);
    if (!rec.netlistBytes) {
      const e = new Unresolvable(
        `netlist body of ${key} not fetched (${rec.netlistLength ?? "unknown"} bytes)`,
      );
      built.set(key, e);
      throw e;
    }
    building.add(key);
    try {
      const c = buildCircuit(rec.netlistBytes, rec.nIn, rec.nOut, (cpu, id) =>
        resolveKey(keyOf(cpu, id)),
      );
      built.set(key, c);
      return c;
    } catch (err) {
      built.set(key, err);
      throw err;
    } finally {
      building.delete(key);
    }
  };

  for (const x of circuits) {
    if (!x.netlistBytes) continue;
    try {
      const els = decodeNetlist(x.netlistBytes, x.nIn);
      x.counts = { nand: 0, latch: 0, ref: 0 };
      for (const e of els)
        x.counts[
          e.op === OP_NAND ? "nand" : e.op === OP_LATCH ? "latch" : "ref"
        ] += 1;
      x.roundTrip = hexBody(encodeNetlist(els)) === hexBody(x.netlistBytes);
      const seen = new Map();
      for (const e of els.filter((el) => el.op === OP_REF)) {
        const k = keyOf(e.cpu, e.id);
        const prev = seen.get(k);
        if (prev) prev.uses += 1;
        else
          seen.set(k, {
            cpu: getAddress(e.cpu),
            id: Number(e.id),
            nIns: e.ins.length,
            nOuts: e.nOut,
            uses: 1,
          });
      }
      x.refs = [...seen.values()];
    } catch (err) {
      x.decodeError = errMsg(err);
    }
  }

  for (const x of circuits) {
    if (!x.netlistBytes || x.decodeError) continue;
    try {
      const c = resolveKey(keyOf(x.cpu, x.id));
      x.local = { gateCount: c.nGates, nState: c.nState, refDepth: c.depth };
      x.wellFormed = true;
      x.flattenedMatch = c.nGates === x.gateCount && c.nState === x.nState;
    } catch (err) {
      if (err instanceof Unresolvable) x.localUnavailable = errMsg(err);
      else {
        x.wellFormed = false;
        x.decodeError = errMsg(err);
      }
    }
  }

  for (const x of circuits) {
    for (const r of x.refs ?? []) {
      const t = index.get(keyOf(r.cpu, r.id));
      const pc = cpuByAddr.get(x.cpu.toLowerCase());
      const tc = cpuByAddr.get(r.cpu.toLowerCase());
      r.cpuIndex = tc?.index ?? null;
      r.cpuName = tc?.name ?? null;
      r.targetExists = Boolean(t && t.nIn !== undefined);
      r.targetPinsMatch = r.targetExists
        ? t.nIn === r.nIns && t.nOut === r.nOuts
        : null;
      r.targetOwner = t?.owner ?? null;
      r.targetCpuCreator = tc?.creator ?? null;
      r.crossOwner =
        r.targetOwner && x.owner ? r.targetOwner !== x.owner : null;
      r.crossCpu = r.cpu.toLowerCase() !== x.cpu.toLowerCase();
      r.crossCpuCreator =
        pc?.creator && tc?.creator ? pc.creator !== tc.creator : null;
    }
  }
  return { resolveKey, index };
}

async function computeTruthTables(rpc, tag, circuits, resolveKey) {
  const eligible = [];
  for (const x of circuits) {
    if (x.nIn === undefined) {
      x.truthTableSkip = "circuitInfo unavailable";
      continue;
    }
    const reasons = [];
    if (x.nState !== 0) reasons.push("has state (nState > 0)");
    if (x.nIn > TT_MAX_IN) reasons.push(`nIn ${x.nIn} > ${TT_MAX_IN}`);
    if (x.nOut > TT_MAX_OUT) reasons.push(`nOut ${x.nOut} > ${TT_MAX_OUT}`);
    if (x.gateCount > TT_MAX_GATES)
      reasons.push(`gateCount ${x.gateCount} > ${TT_MAX_GATES}`);
    if (reasons.length) x.truthTableSkip = reasons.join("; ");
    else eligible.push(x);
  }
  const calls = [];
  for (const x of eligible) {
    const depth = x.local?.refDepth ?? 4;
    for (let i = 0; i < 2 ** x.nIn; i += 1) {
      const inputs =
        x.nIn === 0 ? "0x" : toHex(i, { size: Math.ceil(x.nIn / 8) });
      calls.push({
        x,
        row: i,
        target: x.cpu,
        callData: enc(circuitsAbi, "eval", [BigInt(x.id), inputs]),
        gas: 70_000 + 3_000 * x.gateCount + 120_000 * depth,
        ret: 96,
      });
    }
  }
  const res = await runCalls(rpc, calls, tag, {
    label: "eval",
    maxGas: 30_000_000,
  });
  const retry = [];
  calls.forEach((c, k) => {
    c.x.truthTableChain ??= new Array(2 ** c.x.nIn).fill(null);
    const d = decodeResult(circuitsAbi, "eval", res[k]);
    if (d.ok) c.x.truthTableChain[c.row] = d.value.slice(2);
    else retry.push({ c, error: d.error });
  });
  // A failed sub-call inside a multicall may be gas starvation; repeat it alone before believing it.
  for (const { c } of retry) {
    try {
      const raw = await rpc.request("eth_call", [
        { to: c.target, data: c.callData },
        tag,
      ]);
      c.x.truthTableChain[c.row] = decodeFunctionResult({
        abi: circuitsAbi,
        functionName: "eval",
        data: raw,
      }).slice(2);
    } catch (err) {
      c.x.evalErrors ??= [];
      c.x.evalErrors.push({
        row: c.row,
        error:
          err.kind === "revert" && err.data
            ? revertReason(err.data)
            : errMsg(err),
      });
    }
  }
  for (const x of eligible) {
    try {
      const c = resolveKey(keyOf(x.cpu, x.id));
      x.truthTableLocal = range(2 ** x.nIn).map((i) =>
        hexBody(
          pack(
            beat(
              c,
              [],
              range(x.nIn).map((j) => (i >> j) & 1),
            ).outputs,
          ),
        ),
      );
    } catch (err) {
      x.truthTableLocal = null;
      x.truthTableLocalError = errMsg(err);
    }
    const chainComplete = x.truthTableChain?.every((v) => v !== null);
    x.truthTableMatch =
      chainComplete && x.truthTableLocal
        ? x.truthTableChain.every((v, i) => v === x.truthTableLocal[i])
        : null;
    const rows = chainComplete ? x.truthTableChain : x.truthTableLocal;
    if (rows)
      x.functions = outputColumns(rows, x.nIn, x.nOut).map((bits) =>
        nameColumn(bits, x.nIn),
      );
  }
  return {
    eligible: eligible.length,
    evalCalls: calls.length,
    retried: retry.length,
  };
}

// ---------------------------------------------------------------------------------------------
// Authors from TapedOut logs
// ---------------------------------------------------------------------------------------------

async function probeLogSpan(rpc, toBlock) {
  const attempts = [];
  for (const span of [100_000, 50_000, 10_000, 5_000, 1_000, 100]) {
    const from = toBlock - BigInt(span) + 1n;
    try {
      const logs = await rpc.request("eth_getLogs", [
        {
          fromBlock: toHex(from),
          toBlock: toHex(toBlock),
          topics: [TAPED_OUT_TOPIC],
        },
      ]);
      attempts.push({ span, ok: true, logs: logs.length });
      return { maxSpan: span, attempts };
    } catch (err) {
      attempts.push({ span, ok: false, error: errMsg(err) });
    }
  }
  return { maxSpan: 0, attempts };
}

async function scanAuthors(cpus, circuits, pin, rpcSurvey) {
  const out = {
    attempted: true,
    candidates: [],
    endpoint: null,
    span: null,
    ranges: 0,
    logs: 0,
    coverage: null,
    notes: [],
  };
  let chosen = null;
  if (rpcSurvey && !process.env.LOG_RPCS) {
    // The survey already measured every endpoint's eth_getLogs range cap at the pinned block; reuse it.
    for (const e of rpcSurvey.endpoints) {
      out.candidates.push({
        url: e.url,
        maxSpan: e.getLogs.maxSpan,
        source: "rpc survey",
        attempts: e.getLogs.attempts,
      });
    }
    const best = [...rpcSurvey.endpoints]
      .filter((e) => e.chainId === CHAIN_ID)
      .sort((a, b) => b.getLogs.maxSpan - a.getLogs.maxSpan)[0];
    if (best && best.getLogs.maxSpan >= LOG_MIN_SPAN) {
      chosen = {
        url: best.url,
        rpc: new JsonRpc(best.url, {
          maxInFlight: 1,
          minIntervalMs: 2000,
          maxRetries: 5,
        }),
        span: best.getLogs.maxSpan,
      };
    }
  } else {
    for (const url of LOG_RPC_CANDIDATES) {
      const rpc = new JsonRpc(url, {
        maxInFlight: 1,
        minIntervalMs: 2000,
        maxRetries: 3,
      });
      const entry = { url, source: "probe" };
      try {
        entry.chainId = Number(await rpc.request("eth_chainId", []));
        if (entry.chainId !== CHAIN_ID)
          throw new Error(`chainId ${entry.chainId}`);
        Object.assign(entry, await probeLogSpan(rpc, pin.number));
      } catch (err) {
        entry.error = errMsg(err);
        entry.maxSpan = 0;
      }
      out.candidates.push(entry);
      log(
        "authors",
        `${url}: max eth_getLogs span ${entry.maxSpan || "none"}${entry.error ? ` (${entry.error})` : ""}`,
      );
      if (entry.maxSpan >= LOG_MIN_SPAN) {
        chosen = { url, rpc, span: entry.maxSpan };
        break;
      }
    }
  }
  if (!chosen) {
    out.attempted = false;
    out.notes.push(
      `No endpoint served eth_getLogs ranges of at least ${LOG_MIN_SPAN} blocks without a key, so the full TapedOut scan did not run.`,
    );
    log("authors", out.notes.at(-1));
    return out;
  }
  log(
    "authors",
    `scanning TapedOut/CPUCreated logs on ${chosen.url} in ${chosen.span}-block ranges`,
  );
  out.endpoint = chosen.url;
  out.span = chosen.span;

  const cpuSet = new Set(
    cpus.filter((c) => c.circuits).map((c) => c.circuits.toLowerCase()),
  );
  const byKey = new Map(circuits.map((x) => [keyOf(x.cpu, x.id), x]));
  const cpuByAddr = new Map(
    cpus.filter((c) => c.circuits).map((c) => [c.circuits.toLowerCase(), c]),
  );
  const tapedOut = [];
  const unscanned = [];
  let from = FACTORY_DEPLOY_BLOCK;
  const total = Number(pin.number - FACTORY_DEPLOY_BLOCK + 1n);
  let consecutiveFailures = 0;
  while (from <= pin.number) {
    let span = BigInt(chosen.span);
    let to = from + span - 1n > pin.number ? pin.number : from + span - 1n;
    let logs = null;
    while (logs === null) {
      try {
        logs = await chosen.rpc.request("eth_getLogs", [
          {
            fromBlock: toHex(from),
            toBlock: toHex(to),
            topics: [[TAPED_OUT_TOPIC, CPU_CREATED_TOPIC]],
          },
        ]);
        consecutiveFailures = 0;
      } catch (err) {
        const rateLimited = /rate.?limit|too many|HTTP 429/i.test(err.message);
        if (
          !rateLimited &&
          span > 1000n &&
          /range|size|exceed|too large|max/i.test(err.message)
        ) {
          span /= 2n;
          to = from + span - 1n > pin.number ? pin.number : from + span - 1n;
          continue;
        }
        unscanned.push({ from, to, error: errMsg(err) });
        consecutiveFailures += 1;
        logs = [];
      }
    }
    if (consecutiveFailures >= 3) {
      if (to < pin.number)
        unscanned.push({
          from: to + 1n,
          to: pin.number,
          error: "not attempted: 3 consecutive ranges failed, scan stopped",
        });
      out.notes.push(
        `Log scan stopped early on ${chosen.url} after 3 consecutive failed ranges.`,
      );
      break;
    }
    out.ranges += 1;
    out.logs += logs.length;
    for (const l of logs) {
      const emitter = l.address.toLowerCase();
      if (
        l.topics[0] === TAPED_OUT_TOPIC &&
        cpuSet.has(emitter) &&
        l.topics.length === 3
      ) {
        const [gateCount, nState] = decodeAbiParameters(
          [{ type: "uint32" }, { type: "uint32" }],
          l.data,
        );
        tapedOut.push({
          cpu: emitter,
          id: BigInt(l.topics[1]),
          author: getAddress(`0x${l.topics[2].slice(26)}`),
          gateCount,
          nState,
          block: BigInt(l.blockNumber),
          tx: l.transactionHash,
          logIndex: Number(l.logIndex),
        });
      } else if (
        l.topics[0] === CPU_CREATED_TOPIC &&
        emitter === FACTORY.toLowerCase() &&
        l.topics.length === 4
      ) {
        const c = cpuByAddr.get(`0x${l.topics[1].slice(26)}`.toLowerCase());
        if (c) {
          c.createdBlock = BigInt(l.blockNumber);
          c.createdTx = l.transactionHash;
          c.createdEventCreator = getAddress(`0x${l.topics[3].slice(26)}`);
        }
      }
    }
    const doneBlocks = Number(to - FACTORY_DEPLOY_BLOCK + 1n);
    if (out.ranges % 5 === 0 || to === pin.number)
      log(
        "authors",
        `${((100 * doneBlocks) / total).toFixed(0)}% of blocks scanned, ${tapedOut.length} TapedOut logs`,
      );
    from = to + 1n;
  }
  out.unscanned = unscanned;

  const seen = new Map();
  let foreign = 0;
  let infoMismatch = 0;
  for (const t of tapedOut) {
    const k = keyOf(t.cpu, t.id);
    const x = byKey.get(k);
    if (!x) {
      foreign += 1;
      continue;
    }
    seen.set(k, (seen.get(k) ?? 0) + 1);
    x.author = t.author;
    x.authorSource = `TapedOut log via ${chosen.url}`;
    x.tapeoutBlock = t.block;
    x.tapeoutTx = t.tx;
    x.tapeoutLogIndex = t.logIndex;
    if (t.gateCount !== x.gateCount || t.nState !== x.nState) {
      infoMismatch += 1;
      x.errors.tapedOutLog = `log gateCount/nState ${t.gateCount}/${t.nState} != circuitInfo ${x.gateCount}/${x.nState}`;
    }
  }
  const duplicates = [...seen.values()].filter((n) => n > 1).length;
  const missing = circuits.filter((x) => !seen.has(keyOf(x.cpu, x.id)));
  out.coverage = {
    circuits: circuits.length,
    withAuthor: seen.size,
    missing: missing.length,
    missingSample: missing.slice(0, 10).map((x) => `${x.cpu}#${x.id}`),
    duplicates,
    logsFromIdsBeyondCatalog: foreign,
    gateCountOrStateMismatch: infoMismatch,
    cpusWithCreatedEvent: cpus.filter((c) => c.createdBlock !== undefined)
      .length,
    createdEventCreatorMismatch: cpus.filter(
      (c) =>
        c.createdEventCreator &&
        c.creator &&
        c.createdEventCreator !== c.creator,
    ).length,
  };
  out.requests = chosen.rpc.stats;
  return out;
}

/** Re-read a sample of TapedOut logs from the main RPC (100-block cap) to check the wide-range log node. */
async function verifyAuthorSample(mainRpc, sample) {
  const results = [];
  for (const x of sample) {
    if (x.tapeoutBlock === undefined) continue;
    try {
      const logs = await mainRpc.request("eth_getLogs", [
        {
          fromBlock: toHex(x.tapeoutBlock),
          toBlock: toHex(x.tapeoutBlock),
          address: x.cpu,
          topics: [TAPED_OUT_TOPIC, toHex(BigInt(x.id), { size: 32 })],
        },
      ]);
      const l = logs.find((y) => y.transactionHash === x.tapeoutTx);
      const author = l ? getAddress(`0x${l.topics[2].slice(26)}`) : null;
      results.push({
        cpu: x.cpu,
        id: x.id,
        block: x.tapeoutBlock,
        ok: author === x.author,
        author,
      });
    } catch (err) {
      results.push({
        cpu: x.cpu,
        id: x.id,
        block: x.tapeoutBlock,
        ok: false,
        error: errMsg(err),
      });
    }
  }
  return {
    checked: results.length,
    matched: results.filter((r) => r.ok).length,
    results,
  };
}

/** Circuits whose author matters most: cross-owner REF parents and children, one parent per cross-CPU pattern, top AND/XOR picks. */
function authorTargets(circuits, cpuByAddr, max, { onlyMissing = true } = {}) {
  const byKey = new Map(circuits.map((x) => [keyOf(x.cpu, x.id), x]));
  const picked = [];
  const seen = new Set();
  const add = (x) => {
    if (x && !seen.has(x) && !(onlyMissing && x.author)) {
      seen.add(x);
      picked.push(x);
    }
  };
  for (const x of circuits) {
    if (x.refs?.some((r) => r.crossOwner)) {
      if (x.nState !== 0) continue;
      add(x);
      for (const r of x.refs) add(byKey.get(keyOf(r.cpu, r.id)));
    }
  }
  const patterns = new Map();
  for (const x of circuits) {
    for (const r of x.refs ?? []) {
      const k = `${x.cpu}|${keyOf(r.cpu, r.id)}`;
      if ((r.crossCpu || r.crossOwner) && !patterns.has(k))
        patterns.set(k, [x, byKey.get(keyOf(r.cpu, r.id))]);
    }
  }
  for (const [p, c] of patterns.values()) {
    add(p);
    add(c);
  }
  const combos = circuits.filter((x) => x.functions);
  for (const fn of ["AND", "XOR"])
    for (const x of pickCandidates(fn, combos, cpuByAddr).slice(0, 8)) add(x);
  return picked.slice(0, max);
}

/**
 * Finds each target's TapedOut log without wide eth_getLogs ranges. Ids are assigned in order, so a circuit was taped out
 * in the first block where its processor's nextId() >= id. Bisect that block on archive state (all targets start from
 * the same interval and split at the same midpoints, so targets sharing an interval share one Multicall3 probe), stop at
 * windows of <= 100 blocks, then read the log with one eth_getLogs inside the main RPC's 100-block cap.
 */
async function locateAuthorsByBisection(rpc, targets, pin) {
  const before = rpc.stats.requests;
  const state = targets.map((x) => ({
    x,
    lo: FACTORY_DEPLOY_BLOCK - 1n,
    hi: pin.number,
  }));
  let rounds = 0;
  for (;;) {
    const open = state.filter((s) => s.hi - s.lo > 100n);
    if (!open.length) break;
    rounds += 1;
    const groups = new Map();
    for (const s of open) {
      const k = `${s.lo}:${s.hi}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(s);
    }
    await Promise.all(
      [...groups.values()].map(async (g) => {
        const mid = (g[0].lo + g[0].hi) / 2n;
        const cpusHere = [...new Set(g.map((s) => s.x.cpu))];
        const res = await runCalls(
          rpc,
          cpusHere.map((c) => ({
            target: c,
            callData: enc(circuitsAbi, "nextId"),
          })),
          toHex(mid),
          { label: "authors" },
        );
        const nextIdAt = new Map(
          cpusHere.map((c, i) => {
            const d = decodeResult(circuitsAbi, "nextId", res[i]);
            return [c, d.ok ? Number(d.value) : 0]; // no code yet at that block reads as 0 circuits
          }),
        );
        for (const s of g) {
          if (nextIdAt.get(s.x.cpu) >= s.x.id) s.hi = mid;
          else s.lo = mid;
        }
      }),
    );
  }
  const results = [];
  for (const s of state) {
    const r = { cpu: s.x.cpu, id: s.x.id, window: [s.lo + 1n, s.hi] };
    try {
      const logs = await rpc.request("eth_getLogs", [
        {
          fromBlock: toHex(s.lo + 1n),
          toBlock: toHex(s.hi),
          address: s.x.cpu,
          topics: [TAPED_OUT_TOPIC, toHex(BigInt(s.x.id), { size: 32 })],
        },
      ]);
      r.logs = logs.length;
      if (logs.length === 1) {
        const l = logs[0];
        const [gateCount, nState] = decodeAbiParameters(
          [{ type: "uint32" }, { type: "uint32" }],
          l.data,
        );
        r.author = getAddress(`0x${l.topics[2].slice(26)}`);
        r.block = BigInt(l.blockNumber);
        r.tx = l.transactionHash;
        r.infoMatches = gateCount === s.x.gateCount && nState === s.x.nState;
        s.x.author = r.author;
        s.x.authorSource = `TapedOut log via ${rpc.url} (bisection)`;
        s.x.tapeoutBlock = r.block;
        s.x.tapeoutTx = r.tx;
        s.x.tapeoutLogIndex = Number(l.logIndex);
      }
    } catch (err) {
      r.error = errMsg(err);
    }
    results.push(r);
  }
  return {
    method:
      "nextId() bisection on archive state, then one eth_getLogs per circuit in a <= 100-block window",
    targets: targets.length,
    found: results.filter((r) => r.author).length,
    rounds,
    requests: rpc.stats.requests - before,
    results,
  };
}

function assignCrossAuthor(circuits) {
  const byKey = new Map(circuits.map((x) => [keyOf(x.cpu, x.id), x]));
  for (const x of circuits) {
    for (const r of x.refs ?? []) {
      const t = byKey.get(keyOf(r.cpu, r.id));
      r.targetAuthor = t?.author ?? null;
      r.crossAuthor =
        r.targetAuthor && x.author ? r.targetAuthor !== x.author : null;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// RPC survey (raw fetch, single attempts, so failures are measured rather than retried away)
// ---------------------------------------------------------------------------------------------

/** One raw JSON-RPC POST. With retryOn429, a rate-limited answer is retried once after 2.5 s (never used for timings). */
async function rawCall(
  url,
  method,
  params,
  { timeoutMs = 20_000, retryOn429 = false } = {},
) {
  const first = await rawCallOnce(url, method, params, timeoutMs);
  if (
    !retryOn429 ||
    first.status !== 429 ||
    /limited to|block range|max/i.test(first.error ?? "")
  )
    return first;
  await sleep(2500);
  return {
    ...(await rawCallOnce(url, method, params, timeoutMs)),
    retriedAfter429: true,
  };
}

async function rawCallOnce(url, method, params, timeoutMs) {
  const t = performance.now();
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    const ms = Math.round(performance.now() - t);
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      return {
        ms,
        status: res.status,
        error: `non-JSON (HTTP ${res.status}): ${/^\s*</.test(text) ? `HTML error page (${text.length} bytes)` : text.slice(0, 120)}`,
      };
    }
    if (!res.ok) {
      const er = body.error ?? body;
      const message =
        typeof er === "string"
          ? body.message
            ? `${er}: ${body.message}`
            : er
          : (er.message ?? text);
      return {
        ms,
        status: res.status,
        error: `HTTP ${res.status}: ${String(message).slice(0, 300)}`,
      };
    }
    if (body.error !== undefined) {
      const m =
        typeof body.error === "string"
          ? body.error
          : (body.error.message ?? JSON.stringify(body.error));
      return {
        ms,
        status: res.status,
        error: m.slice(0, 200),
        errorData: body.error?.data,
      };
    }
    return { ms, status: res.status, result: body.result };
  } catch (err) {
    return {
      ms: Math.round(performance.now() - t),
      status: 0,
      error: errMsg(err),
    };
  }
}

function curlHeaders(args) {
  try {
    const raw = execFileSync("curl", ["-s", "-i", "-m", "20", ...args], {
      encoding: "utf8",
      timeout: 25_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const blocks = raw.split(/\r?\n\r?\n/);
    let i = 0;
    while (
      i + 1 < blocks.length &&
      /^HTTP\/\S+ 1\d\d/.test(blocks[i]) &&
      /^HTTP\//.test(blocks[i + 1])
    )
      i += 1;
    const lines = blocks[i].split(/\r?\n/);
    const status = Number(lines[0].split(" ")[1]);
    const headers = {};
    for (const line of lines.slice(1)) {
      const at = line.indexOf(":");
      if (at < 0) continue;
      const k = line.slice(0, at).trim().toLowerCase();
      headers[k] ??= [];
      headers[k].push(line.slice(at + 1).trim());
    }
    return {
      status,
      headers,
      body: blocks
        .slice(i + 1)
        .join("\n\n")
        .slice(0, 300),
    };
  } catch (err) {
    return { status: 0, headers: {}, error: errMsg(err) };
  }
}

function corsFacts(r) {
  const acao = r.headers?.["access-control-allow-origin"] ?? [];
  return {
    status: r.status,
    allowOrigin: acao,
    allowMethods:
      (r.headers?.["access-control-allow-methods"] ?? []).join(", ") || null,
    allowHeaders:
      (r.headers?.["access-control-allow-headers"] ?? []).join(", ") || null,
    vary: (r.headers?.vary ?? []).join(", ") || null,
    error: r.error ?? null,
    body: r.body ?? null,
  };
}

const originAllowed = (acao) =>
  acao.length === 1 && (acao[0] === "*" || acao[0] === ORIGIN);
const contentTypeAllowed = (ah) =>
  Boolean(ah) &&
  (ah.trim() === "*" ||
    ah
      .toLowerCase()
      .split(",")
      .map((s) => s.trim())
      .includes("content-type"));

async function surveyEndpoint(url, source, pin, reference) {
  const gap = () => sleep(250);
  const r = { url, source };
  const id = await rawCall(url, "eth_chainId", []);
  r.chainId = id.result ? Number(id.result) : null;
  r.chainIdError = id.error ?? null;
  await gap();
  const bn = await rawCall(url, "eth_blockNumber", []);
  r.head = bn.result ? Number(BigInt(bn.result)) : null;
  r.headError = bn.error ?? null;
  await gap();
  const cv = await rawCall(url, "web3_clientVersion", []);
  r.clientVersion = cv.result ?? null;
  await gap();

  const evalInputs = ["0x00", "0x01", "0x02", "0x03", "0x01"];
  const expected = ["0x00", "0x01", "0x01", "0x00", "0x01"];
  r.eval = {
    target: `${REFERENCE_XOR.cpu}#${REFERENCE_XOR.id}`,
    blockTag: "latest",
    calls: [],
  };
  for (let i = 0; i < evalInputs.length; i += 1) {
    const x = await rawCall(url, "eth_call", [
      {
        to: REFERENCE_XOR.cpu,
        data: enc(circuitsAbi, "eval", [REFERENCE_XOR.id, evalInputs[i]]),
      },
      "latest",
    ]);
    let out = null;
    if (x.result) {
      try {
        out = decodeFunctionResult({
          abi: circuitsAbi,
          functionName: "eval",
          data: x.result,
        });
      } catch {
        out = null;
      }
    }
    r.eval.calls.push({
      input: evalInputs[i],
      ms: x.ms,
      output: out,
      correct: out === expected[i],
      error: x.error ?? null,
    });
    await gap();
  }
  const okMs = r.eval.calls.filter((c) => c.correct).map((c) => c.ms);
  r.eval.okCount = okMs.length;
  r.eval.minMs = okMs.length ? Math.min(...okMs) : null;
  r.eval.medianMs = median(okMs);
  r.eval.maxMs = okMs.length ? Math.max(...okMs) : null;

  r.archive = {};
  for (const [label, blk] of [
    ["minus1000", pin.number - 1000n],
    ["minus1000000", pin.number - 1_000_000n],
  ]) {
    const x = await rawCall(
      url,
      "eth_call",
      [{ to: FACTORY, data: enc(factoryAbi, "cpuCount") }, toHex(blk)],
      { retryOn429: true },
    );
    const value =
      x.result && x.result !== "0x" ? Number(BigInt(x.result)) : null;
    r.archive[label] = {
      block: Number(blk),
      ok: value !== null && value === reference.archive[label],
      value,
      expected: reference.archive[label],
      error: x.error ?? null,
    };
    await gap();
  }

  // The probe returns GAS at its first opcode; adding the intrinsic overhead (calibrated with a 1M-gas call) gives the gas the node granted.
  const oneM = await rawCall(
    url,
    "eth_call",
    [{ data: GAS_PROBE_INITCODE, gas: toHex(1_000_000n) }, "latest"],
    { retryOn429: true },
  );
  await gap();
  const big = await rawCall(
    url,
    "eth_call",
    [{ data: GAS_PROBE_INITCODE, gas: toHex(10_000_000_000n) }, "latest"],
    { retryOn429: true },
  );
  await gap();
  const dflt = await rawCall(
    url,
    "eth_call",
    [{ data: GAS_PROBE_INITCODE }, "latest"],
    { retryOn429: true },
  );
  await gap();
  const left = (x) =>
    x.result && x.result !== "0x" ? Number(BigInt(x.result)) : null;
  const overhead = left(oneM) !== null ? 1_000_000 - left(oneM) : null;
  const granted = (x) =>
    left(x) !== null && overhead !== null ? left(x) + overhead : null;
  r.gasCap = {
    overhead,
    cap: granted(big) ?? granted(dflt),
    oversizeRequest:
      granted(big) !== null
        ? "clamped to the cap"
        : granted(dflt) !== null && big.error
          ? `rejected: ${big.error}`
          : `unknown (${big.error ?? "no answer"})`,
    defaultNoGasParam: granted(dflt),
    errors: [oneM.error, big.error, dflt.error].filter(Boolean),
  };

  r.getLogs = { attempts: [] };
  for (const span of [100_000, 10_000, 1_000, 100]) {
    const x = await rawCall(
      url,
      "eth_getLogs",
      [
        {
          fromBlock: toHex(pin.number - BigInt(span) + 1n),
          toBlock: toHex(pin.number),
          topics: [TAPED_OUT_TOPIC],
        },
      ],
      { timeoutMs: 60_000, retryOn429: true },
    );
    r.getLogs.attempts.push({
      span,
      ok: Array.isArray(x.result),
      logs: Array.isArray(x.result) ? x.result.length : null,
      ms: x.ms,
      error: x.error ?? null,
      retriedAfter429: x.retriedAfter429 ?? false,
    });
    await gap();
    if (Array.isArray(x.result)) break;
  }
  r.getLogs.maxSpan = r.getLogs.attempts.find((a) => a.ok)?.span ?? 0;

  const preflight = corsFacts(
    curlHeaders([
      "-X",
      "OPTIONS",
      "-H",
      `Origin: ${ORIGIN}`,
      "-H",
      "Access-Control-Request-Method: POST",
      "-H",
      "Access-Control-Request-Headers: content-type",
      url,
    ]),
  );
  const post = corsFacts(
    curlHeaders([
      "-X",
      "POST",
      "-H",
      `Origin: ${ORIGIN}`,
      "-H",
      "content-type: application/json",
      "--data",
      '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}',
      url,
    ]),
  );
  let postResult = null;
  try {
    postResult = JSON.parse(post.body ?? "").result ?? null;
  } catch {
    postResult = null;
  }
  const corsOk =
    preflight.status >= 200 &&
    preflight.status < 300 &&
    originAllowed(preflight.allowOrigin) &&
    contentTypeAllowed(preflight.allowHeaders) &&
    originAllowed(post.allowOrigin);
  r.cors = {
    preflight,
    post,
    corsHeadersOk: corsOk,
    postAnswered: postResult === toHex(CHAIN_ID),
    browserDirect: corsOk && postResult === toHex(CHAIN_ID),
  };
  return r;
}

async function chainlistRpcs() {
  try {
    const res = await fetch("https://chainlist.org/rpcs.json", {
      headers: { "user-agent": USER_AGENT },
      signal: AbortSignal.timeout(30_000),
    });
    const all = await res.json();
    const entry = (Array.isArray(all) ? all : Object.values(all)).find(
      (c) => c?.chainId === CHAIN_ID,
    );
    const urls = (entry?.rpc ?? [])
      .map((x) => (typeof x === "string" ? x : x.url))
      .filter((u) => /^https:\/\//.test(u) && !u.includes("${"));
    return {
      source: "chainlist.org/rpcs.json (live)",
      urls,
      skippedNonHttp: (entry?.rpc ?? [])
        .map((x) => (typeof x === "string" ? x : x.url))
        .filter((u) => !/^https:\/\//.test(u)),
    };
  } catch (err) {
    return {
      source: `static list (chainlist fetch failed: ${errMsg(err)})`,
      urls: STATIC_SURVEY_RPCS,
      skippedNonHttp: [],
    };
  }
}

async function surveyRpcs(mainRpc, pin) {
  const list = await chainlistRpcs();
  const urls = [...new Set([...list.urls, TAPEOUT_LOG_NODE])];
  const reference = { archive: {} };
  for (const [label, blk] of [
    ["minus1000", pin.number - 1000n],
    ["minus1000000", pin.number - 1_000_000n],
  ]) {
    reference.archive[label] = Number(
      BigInt(
        await mainRpc.request("eth_call", [
          { to: FACTORY, data: enc(factoryAbi, "cpuCount") },
          toHex(blk),
        ]),
      ),
    );
  }
  const endpoints = [];
  for (const url of urls) {
    const source =
      url === TAPEOUT_LOG_NODE ? "TapeOut site log node" : list.source;
    log("rpc", `surveying ${url}`);
    endpoints.push(await surveyEndpoint(url, source, pin, reference));
  }
  return {
    listSource: list.source,
    skippedNonHttp: list.skippedNonHttp,
    origin: ORIGIN,
    reference,
    endpoints,
  };
}

// ---------------------------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------------------------

const mdEsc = (s, max = 40) => {
  const t = String(s ?? "")
    .replace(/\p{Cc}+/gu, " ")
    .replace(/\|/g, "\\|")
    .replace(/`/g, "'")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/[\u2013\u2014]/g, "-")
    .trim();
  return t.length > max ? `${t.slice(0, max - 1)}...` : t || "(empty)";
};
const code = (s) => (s === null || s === undefined ? "n/a" : `\`${s}\``);
const yn = (v) => (v === true ? "yes" : v === false ? "no" : "n/a");
const table = (headers, rows) =>
  [
    `| ${headers.join(" | ")} |`,
    `|${headers.map(() => "---").join("|")}|`,
    ...rows.map((r) => `| ${r.join(" | ")} |`),
  ].join("\n");
const okb = (wei) =>
  wei === null || wei === undefined ? "n/a" : `${formatEther(BigInt(wei))} OKB`;

function moduleRows(list, cpuByAddr) {
  return list.map((x) => {
    const c = cpuByAddr.get(x.cpu.toLowerCase());
    return [
      code(x.cpu),
      mdEsc(c?.name),
      `#${x.id}`,
      String(x.gateCount),
      code(x.owner),
      x.author ? code(x.author) : "n/a",
      yn(x.truthTableMatch),
    ];
  });
}

const SHOW_ALL_UP_TO = 60;
const SHOW_CAPPED = 30;
const PER_CPU_CAP = 3;

/** "#4 to #103" for a contiguous run, otherwise the first few ids and how many more follow. */
function idList(ids) {
  const sorted = [...ids].sort((a, b) => a - b);
  if (sorted.length <= 6) return sorted.map((i) => `#${i}`).join(", ");
  if (sorted.at(-1) - sorted[0] + 1 === sorted.length)
    return `#${sorted[0]} to #${sorted.at(-1)}`;
  return `${sorted
    .slice(0, 3)
    .map((i) => `#${i}`)
    .join(", ")} and ${sorted.length - 3} more up to #${sorted.at(-1)}`;
}

function countBy(list, f) {
  const m = new Map();
  for (const x of list) m.set(f(x), (m.get(f(x)) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

/** Long lists keep at most PER_CPU_CAP rows per processor (input order) so one bulk processor cannot hide the rest. */
function capList(list) {
  if (list.length <= SHOW_ALL_UP_TO) return { shown: list, hidden: 0 };
  const perCpu = new Map();
  const shown = [];
  for (const x of list) {
    const n = perCpu.get(x.cpu) ?? 0;
    if (n >= PER_CPU_CAP) continue;
    shown.push(x);
    perCpu.set(x.cpu, n + 1);
    if (shown.length >= SHOW_CAPPED) break;
  }
  return { shown, hidden: list.length - shown.length };
}

function digest(list, cpuByAddr) {
  const cpuName = (idx, addr) =>
    `${mdEsc(cpuByAddr.get(addr.toLowerCase())?.name, 24)} [${idx}]`;
  const byCpu = countBy(list, (x) => `${x.cpuIndex}|${x.cpu}`);
  return `${list.length} circuits on ${byCpu.length} processors with ${new Set(list.map((x) => x.owner)).size} distinct owners. Most common gate counts: ${countBy(
    list,
    (x) => x.gateCount,
  )
    .slice(0, 5)
    .map(([g, n]) => `${g} gate${g === 1 ? "" : "s"} (${n})`)
    .join(", ")}. Processors with the most: ${byCpu
    .slice(0, 5)
    .map(([k, n]) => {
      const [idx, addr] = k.split("|");
      return `${cpuName(idx, addr)} (${n})`;
    })
    .join(", ")}.`;
}

function cappedTable(list, headers, toRows, cpuByAddr) {
  if (!list.length) return ["None.", ""];
  const { shown, hidden } = capList(list);
  const out = [];
  if (hidden)
    out.push(
      `${digest(list, cpuByAddr)} Showing ${shown.length} rows, smallest first, at most ${PER_CPU_CAP} per processor; all ${list.length} are in \`chain-catalog.json\` (\`circuits[].functions\`).`,
      "",
    );
  out.push(table(headers, toRows(shown)), "");
  return out;
}

function pickCandidates(fnName, combos, cpuByAddr) {
  return combos
    .filter(
      (x) =>
        x.nIn === 2 &&
        x.nOut === 1 &&
        x.functions?.[0] === fnName &&
        x.truthTableMatch === true &&
        x.flattenedMatch === true,
    )
    .sort((a, b) => {
      const ca = cpuByAddr.get(a.cpu.toLowerCase());
      const cb = cpuByAddr.get(b.cpu.toLowerCase());
      const listed = (c) =>
        c?.supplyCap >= 10_000n && c?.minted >= 1n ? 0 : 1;
      return (
        a.gateCount - b.gateCount ||
        listed(ca) - listed(cb) ||
        a.cpuIndex - b.cpuIndex ||
        a.id - b.id
      );
    });
}

function renderSummary(cat) {
  const { meta, cpus, circuits } = cat;
  const cpuByAddr = new Map(
    cpus.filter((c) => c.circuits).map((c) => [c.circuits.toLowerCase(), c]),
  );
  const s = cat.summary;
  const L = [];
  L.push("# TapeOut catalog on X Layer mainnet: scan summary", "");
  L.push(
    `Generated by \`scripts/chain-spike/scan-catalog.mjs\` at ${meta.generatedAt}. Read-only: no transaction was sent and no key was used.`,
    `Every state read is pinned to block **${meta.pinnedBlock.number}** (hash \`${meta.pinnedBlock.hash}\`, ${meta.pinnedBlock.timestamp}) on \`${meta.rpc}\` (chainId ${meta.pinnedBlock.chainId}). The pinned hash was re-read after the scan: ${meta.pinnedBlock.hashStable ? "unchanged" : "CHANGED"}.`,
    `Raw data: \`internal/research/chain-catalog.json\`. Reproduce: \`cd scripts/chain-spike && pnpm install && node scan-catalog.mjs\` (set \`PIN_BLOCK=${meta.pinnedBlock.number}\` to repeat the same snapshot; the main RPC serves archive state).`,
    `Main RPC traffic: ${meta.requestStats.main.requests} HTTP requests (${meta.requestStats.main.retries} retries, ${meta.requestStats.main.failures} failures). Multicall3 \`${MULTICALL3}\` aggregate3 with allowFailure = true for bulk reads.`,
    "",
  );

  const v = meta.vectorCheck;
  L.push("## 1. Local TAP-02 evaluator check", "");
  L.push(
    `The scanner's own decoder and one-beat evaluator ran against \`internal/research/tap02-vectors.json\` before any chain read: valid netlists ${v.valid.pass}/${v.valid.total} (rows and beats ${v.valid.rowsPass}/${v.valid.rows}), ill-formed netlists rejected ${v.illFormed.rejected}/${v.illFormed.total} with the reference reason text ${v.illFormed.exactReason}/${v.illFormed.total}, packing edge cases ${v.packing.pass}/${v.packing.total}. Result: **${v.ok ? "PASS" : "FAIL"}**.`,
    "",
  );
  if (v.failures.length)
    L.push(...v.failures.map((f) => `- ${mdEsc(f, 200)}`), "");

  L.push("## 2. Totals", "");
  L.push(
    table(
      ["Item", "Count"],
      [
        ["Processors (factory.cpuCount)", String(s.cpus)],
        ["Processors with at least one circuit", String(s.cpusWithCircuits)],
        [
          "Processors meeting the TapeOut app listing rule (supplyCap >= 10000 and minted >= 1, per cerebr-TAPEOUT.md section 2; rule not re-verified here)",
          String(s.cpusListed),
        ],
        ["Circuits (sum of nextId)", String(s.circuits)],
        ["Combinational (circuitInfo nState = 0)", String(s.combinational)],
        [
          "With state (nState > 0, LATCH directly or through REF)",
          String(s.withState),
        ],
        ["With a LATCH record in their own netlist", String(s.withLatchRecord)],
        [
          "With at least one REF record",
          `${s.withRef} (${s.refParentsCombinational} combinational)`,
        ],
        [
          "Pure-REF circuits (REF records only, so tapeout burns no transistors)",
          String(s.pureRef),
        ],
        ["REF edges (distinct parent to child pairs)", String(s.refEdges)],
        [
          "REF edges whose child has a different current owner",
          String(s.refEdgesCrossOwner),
        ],
        [
          "REF edges whose child lives on a different processor",
          String(s.refEdgesCrossCpu),
        ],
        [
          "REF edges that are both cross-owner and cross-processor",
          String(s.refEdgesCrossOwnerAndCpu),
        ],
        [
          "REF edges whose child has a different TapedOut author",
          s.refEdgesCrossAuthor === null
            ? "n/a (no authors)"
            : `${s.refEdgesCrossAuthor} of ${s.refEdgesAuthorKnown} with both authors known`,
        ],
        ["Netlist bodies fetched (<= 16 KB)", String(s.netlistsFetched)],
        [
          "Netlist bodies skipped (> 16 KB, length recorded)",
          String(s.netlistsSkipped),
        ],
        [
          "Netlists that decode and re-encode to identical bytes",
          `${s.roundTrip}/${s.decoded}`,
        ],
        [
          "Local flattened gateCount and nState equal circuitInfo",
          `${s.flattenedMatch}/${s.flattenedChecked}`,
        ],
        ["Decode or well-formedness errors", String(s.decodeErrors)],
        [
          "Truth tables computed (comb., nIn <= 4, nOut <= 2, gates <= 4000)",
          String(s.truthTables),
        ],
        [
          "Truth tables where chain eval equals local evaluator",
          `${s.ttMatch}/${s.ttCompared}`,
        ],
        ["Truth-table mismatches", String(s.ttMismatch)],
        ["eval calls made", String(s.evalCalls)],
      ],
    ),
    "",
  );

  L.push("## 3. Call health", "");
  L.push(
    'Every view the scan relies on, with how often it succeeded at the pinned block. "probe.netlistLength" is the deployless length probe (`NetlistLengths.sol`).',
    "",
    table(
      ["Call", "ok", "failed", "first failure"],
      Object.entries(meta.callHealth).map(([k, h]) => [
        code(k),
        String(h.ok),
        String(h.failed),
        h.sampleError ? mdEsc(h.sampleError, 80) : "",
      ]),
    ),
    "",
  );
  const f = meta.factory;
  L.push(
    `Factory \`${f.address}\`: implementation (EIP-1967 slot) \`${f.implementation}\`, deploy block ${f.deployBlock} (${f.deployBlockVerified ? "verified: no code one block earlier" : "NOT verified"}), owner ${code(f.reads.owner?.value)}, protocolWallet ${code(f.reads.protocolWallet?.value)}, isSealed ${String(f.reads.isSealed?.value ?? f.reads.isSealed?.error)}, deployFee ${okb(f.reads.deployFee?.value)}, protocolFee ${okb(f.reads.protocolFee?.value)}.`,
    `TAPEOUT_FEE values seen across processors: ${s.tapeoutFees.map((x) => `${okb(x.fee)} (${x.cpus} processors)`).join(", ")}.`,
    "",
  );

  const combos = circuits.filter((x) => x.functions);
  const two = combos.filter((x) => x.nIn === 2 && x.nOut === 1);
  const order = ["AND", "OR", "NAND", "NOR", "XOR", "XNOR"];
  L.push("## 4. Two-input, one-output modules by function", "");
  L.push(
    `Function names come from the truth table (chain eval when complete, otherwise local). Row i sets input 0 to bit 0 of i and input 1 to bit 1, so AND is 0001, XOR is 0110. "Chain = local" is the per-circuit match flag. "Author" is the TapedOut event author; "Owner" is ownerOf at the pinned block. ${two.length} modules in total.`,
    "",
  );
  const head2 = [
    "CPU",
    "CPU name",
    "Circuit",
    "Gates",
    "Owner",
    "Author",
    "Chain = local",
  ];
  const bySize = (a, b) =>
    a.gateCount - b.gateCount || a.cpuIndex - b.cpuIndex || a.id - b.id;
  for (const fn of order) {
    const list = two.filter((x) => x.functions[0] === fn).sort(bySize);
    L.push(`### ${fn} (${list.length})`, "");
    L.push(
      ...cappedTable(
        list,
        head2,
        (rows) => moduleRows(rows, cpuByAddr),
        cpuByAddr,
      ),
    );
  }
  const others = two
    .filter((x) => !order.includes(x.functions[0]))
    .sort(
      (a, b) => a.functions[0].localeCompare(b.functions[0]) || bySize(a, b),
    );
  L.push(`### Other two-input functions (${others.length})`, "");
  L.push(
    ...cappedTable(
      others,
      ["Function", ...head2],
      (rows) =>
        moduleRows(rows, cpuByAddr).map((r, i) => [
          mdEsc(rows[i].functions[0]),
          ...r,
        ]),
      cpuByAddr,
    ),
  );

  const one = combos.filter((x) => x.nIn === 1 && x.nOut === 1);
  L.push("## 5. One-input, one-output modules (NOT, buffer, constants)", "");
  L.push(
    `Row 0 is input 0, row 1 is input 1: NOT is 10, BUF is 01. ${one.length} modules in total.`,
    "",
  );
  for (const [fn] of countBy(one, (x) => x.functions[0])) {
    const list = one.filter((x) => x.functions[0] === fn).sort(bySize);
    L.push(`### ${fn} (${list.length})`, "");
    L.push(
      ...cappedTable(
        list,
        head2,
        (rows) => moduleRows(rows, cpuByAddr),
        cpuByAddr,
      ),
    );
  }

  const ha = combos.filter((x) => x.nIn === 2 && x.nOut === 2);
  const haLabel = (fns) => {
    const k = fns.join(",");
    if (k === "XOR,AND" || k === "AND,XOR") return "half adder (sum, carry)";
    if (k === "XOR,NOT A AND B")
      return "half subtractor A - B (difference, borrow)";
    if (k === "XOR,A AND NOT B")
      return "half subtractor B - A (difference, borrow)";
    if (k === "A AND NOT B,AND")
      return "1-to-2 demultiplexer (data A, select B)";
    return "other";
  };
  L.push("## 6. Two-input, two-output modules (half-adder-like)", "");
  L.push(
    `Output 0 is bit 0 of the packed output; A is input 0 and B is input 1. ${ha.length} modules in total.`,
    "",
  );
  for (const [k] of countBy(ha, (x) => x.functions.join(", "))) {
    const list = ha.filter((x) => x.functions.join(", ") === k).sort(bySize);
    L.push(
      `### out0, out1 = ${mdEsc(k, 60)} (${list.length}): ${haLabel(list[0].functions)}`,
      "",
    );
    L.push(
      ...cappedTable(
        list,
        head2,
        (rows) => moduleRows(rows, cpuByAddr),
        cpuByAddr,
      ),
    );
  }

  const refParents = circuits
    .filter((x) => x.refs?.length)
    .sort((a, b) => a.cpuIndex - b.cpuIndex || a.id - b.id);
  L.push("## 7. Every circuit that contains REF", "");
  L.push(
    `${refParents.length} parent circuits (${refParents.filter((x) => x.nState === 0).length} combinational), ${s.refEdges} distinct parent to child edges. "Cross owner" compares the current ownerOf of parent and child; "cross author" compares TapedOut authors; "cross CPU" compares processor contracts. "Uses" counts REF records to the same child.`,
    "",
    "### Patterns",
    "",
    "Edges grouped by parent processor and child circuit.",
    "",
  );
  const patterns = new Map();
  for (const x of refParents) {
    for (const r of x.refs) {
      const k = `${x.cpu}|${r.cpu}#${r.id}`;
      const p = patterns.get(k) ?? {
        x,
        r,
        parents: [],
        owners: new Set(),
        authors: new Set(),
        comb: 0,
      };
      p.parents.push(x.id);
      p.owners.add(x.owner);
      if (x.author) p.authors.add(x.author);
      if (x.nState === 0) p.comb += 1;
      patterns.set(k, p);
    }
  }
  L.push(
    table(
      [
        "Parent CPU",
        "Parents (ids)",
        "Combinational",
        "Parent owners",
        "Child",
        "Child owner",
        "Cross owner",
        "Cross CPU",
      ],
      [...patterns.values()]
        .sort((a, b) => b.parents.length - a.parents.length)
        .map((p) => [
          `${mdEsc(cpuByAddr.get(p.x.cpu.toLowerCase())?.name, 20)} [${p.x.cpuIndex}]`,
          `${p.parents.length} (${idList(p.parents)})`,
          String(p.comb),
          p.owners.size === 1
            ? code([...p.owners][0])
            : `${p.owners.size} owners`,
          `${mdEsc(p.r.cpuName, 20)} [${p.r.cpuIndex}] #${p.r.id}`,
          code(p.r.targetOwner),
          p.owners.size === 1
            ? yn(p.r.crossOwner)
            : `${[...p.owners].filter((o) => o !== p.r.targetOwner).length}/${p.owners.size} owners`,
          yn(p.r.crossCpu),
        ]),
    ),
    "",
    "### All edges",
    "",
  );
  L.push(
    refParents.length
      ? table(
          [
            "Parent",
            "Parent owner",
            "In/Out/Gates/State",
            "Parent TT match",
            "Child",
            "Uses",
            "Child owner",
            "Cross owner",
            "Cross author",
            "Cross CPU",
          ],
          refParents.flatMap((x) =>
            x.refs.map((r) => [
              `${mdEsc(cpuByAddr.get(x.cpu.toLowerCase())?.name, 20)} [${x.cpuIndex}] #${x.id}`,
              code(x.owner),
              `${x.nIn}/${x.nOut}/${x.gateCount}/${x.nState}`,
              yn(x.truthTableMatch),
              `${mdEsc(r.cpuName, 20)} [${r.cpuIndex}] #${r.id}`,
              String(r.uses),
              code(r.targetOwner),
              yn(r.crossOwner),
              yn(r.crossAuthor),
              yn(r.crossCpu),
            ]),
          ),
        )
      : "None.",
    "",
  );

  L.push("## 8. Local evaluator versus chain eval", "");
  const mism = circuits.filter((x) => x.truthTableMatch === false);
  const incomplete = circuits.filter(
    (x) => x.truthTableChain && x.truthTableMatch === null,
  );
  L.push(
    `${s.ttCompared} truth tables were compared row by row; ${mism.length} differ.${incomplete.length ? ` ${incomplete.length} could not be compared (missing chain rows or no local result).` : ""}`,
    "",
  );
  for (const x of mism)
    L.push(
      `- MISMATCH ${x.cpu}#${x.id}: chain ${x.truthTableChain.join(",")} local ${x.truthTableLocal.join(",")}`,
    );
  for (const x of incomplete)
    L.push(
      `- Not compared ${x.cpu}#${x.id}: ${mdEsc(x.truthTableLocalError ?? JSON.stringify(x.evalErrors ?? []), 160)}`,
    );
  const flatSkipped = circuits.filter((x) => x.localUnavailable);
  if (flatSkipped.length) {
    L.push(
      `- Flattened-count check and local evaluation skipped for ${flatSkipped.length} circuits because a REF child body is above the fetch cap: ${flatSkipped.map((x) => `${x.cpu}#${x.id}`).join(", ")}.`,
    );
  }
  const flatBad = circuits.filter((x) => x.flattenedMatch === false);
  for (const x of flatBad)
    L.push(
      `- Flattened count differs ${x.cpu}#${x.id}: local ${x.local.gateCount}/${x.local.nState} vs circuitInfo ${x.gateCount}/${x.nState}`,
    );
  const decBad = circuits.filter((x) => x.decodeError);
  for (const x of decBad)
    L.push(`- Decode error ${x.cpu}#${x.id}: ${mdEsc(x.decodeError, 160)}`);
  L.push("");

  const a = cat.authors;
  L.push("## 9. Authors (TapedOut events)", "");
  if (!a?.endpoint) {
    L.push(
      `Full scan: not run. ${a?.notes?.length ? `${a.notes.join(" ")} ` : ""}For every circuit without a located TapedOut log, the current ownerOf is the only provenance in this catalog, and author == current owner is an approximation: circuit NFTs are transferable ERC-721 tokens.`,
      "",
    );
  } else {
    const c = a.coverage;
    L.push(
      `Logs came from \`${a.endpoint}\` in ${a.ranges} eth_getLogs requests of up to ${a.span} blocks, from the factory deploy block ${meta.factory.deployBlock} to the pinned block, filtered on topic0 TapedOut \`${TAPED_OUT_TOPIC}\` or CPUCreated \`${CPU_CREATED_TOPIC}\`. Only logs emitted by registered processor contracts (TapedOut) or the factory (CPUCreated) count.`,
      "",
      table(
        ["Check", "Value"],
        [
          [
            "Circuits with exactly one TapedOut author",
            `${c.withAuthor}/${c.circuits}`,
          ],
          ["Circuits missing a TapedOut log", String(c.missing)],
          ["Duplicate TapedOut logs for one circuit", String(c.duplicates)],
          [
            "Log gateCount/nState different from circuitInfo",
            String(c.gateCountOrStateMismatch),
          ],
          ["Unscanned block ranges", String(a.unscanned.length)],
          [
            "Processors with a CPUCreated event",
            `${c.cpusWithCreatedEvent}/${s.cpus}`,
          ],
          [
            "CPUCreated creator different from transistors.creator()",
            String(c.createdEventCreatorMismatch),
          ],
          [
            "Circuits whose current owner differs from the author",
            String(s.ownerDiffersFromAuthor),
          ],
          [
            "Spot check against the main RPC (same block, same tx)",
            a.verify ? `${a.verify.matched}/${a.verify.checked}` : "n/a",
          ],
        ],
      ),
      "",
    );
    if (a.unscanned.length)
      L.push(
        ...a.unscanned.map(
          (u) => `- Unscanned ${u.from}..${u.to}: ${mdEsc(u.error, 160)}`,
        ),
        "",
      );
  }
  if (a?.candidates?.length) {
    L.push(
      `Log endpoints considered (largest eth_getLogs block range that worked, ending at the pinned block; a full scan needs at least ${LOG_MIN_SPAN}):`,
      "",
      table(
        ["Endpoint", "Max span", "Measured by", "Errors seen"],
        a.candidates.map((e) => [
          code(e.url),
          String(e.maxSpan || "none"),
          e.source ?? "probe",
          mdEsc(
            (e.attempts ?? [])
              .filter((t) => !t.ok)
              .map((t) => `${t.span}: ${t.error}`)
              .join("; ") ||
              e.error ||
              "",
            160,
          ),
        ]),
      ),
      "",
    );
  }
  const tg = a?.targeted;
  if (tg) {
    const byKey = new Map(circuits.map((x) => [keyOf(x.cpu, x.id), x]));
    L.push(
      `### Targeted lookup for ${tg.targets} key circuits`,
      "",
      `Method: ${tg.method}. Targets are the combinational REF parents with a cross-owner child and their children, one parent per cross-processor or cross-owner REF pattern and its child, and the top AND/XOR candidates. Found ${tg.found}/${tg.targets} in ${tg.rounds} bisection rounds and ${tg.requests} requests to \`${meta.rpc}\`, so these authors come from the TapeOut contracts' own logs on the main RPC.`,
      "",
      table(
        [
          "Circuit",
          "Function",
          "Owner",
          "TapedOut author",
          "Owner = author",
          "Tapeout block",
          "Tx",
        ],
        tg.results.map((r) => {
          const x = byKey.get(keyOf(r.cpu, r.id));
          return [
            `${mdEsc(cpuByAddr.get(r.cpu.toLowerCase())?.name, 22)} [${x?.cpuIndex}] #${r.id}`,
            mdEsc(
              x?.functions?.join(" / ") ??
                (x?.nState
                  ? `sequential, ${x.nIn} in / ${x.nOut} out`
                  : `${x?.nIn} in / ${x?.nOut} out`),
              30,
            ),
            code(x?.owner),
            r.author
              ? code(r.author)
              : `not found (${mdEsc(r.error ?? `${r.logs ?? 0} logs in window`, 60)})`,
            r.author ? yn(r.author === x?.owner) : "n/a",
            r.block ? String(r.block) : "n/a",
            r.tx ? code(r.tx) : "n/a",
          ];
        }),
      ),
      "",
    );
  }

  L.push("## 10. Candidates for GateQuest", "");
  const ands = pickCandidates("AND", combos, cpuByAddr);
  const xors = pickCandidates("XOR", combos, cpuByAddr);
  const fmt = (x) => {
    const c = cpuByAddr.get(x.cpu.toLowerCase());
    return `${mdEsc(c?.name, 24)} [${x.cpuIndex}] \`${x.cpu}\` #${x.id}, ${x.gateCount} gates, owner \`${x.owner}\`${x.author ? `, author \`${x.author}\`` : ""}${c?.supplyCap >= 10_000n && c?.minted >= 1n ? ", processor meets the listing rule" : ""}`;
  };
  L.push(
    "Only modules whose chain truth table equals the local evaluator and whose flattened counts equal circuitInfo are listed, smallest first, processors meeting the TapeOut listing rule before others. Authors shown here come from the targeted lookup in section 9.",
    "",
    "**AND**",
    "",
    ...(ands.slice(0, 8).map((x) => `- ${fmt(x)}`) || []),
    ands.length ? "" : "- none found",
    "",
    "**XOR**",
    "",
    ...xors.slice(0, 8).map((x) => `- ${fmt(x)}`),
    xors.length ? "" : "- none found",
    "",
  );
  const pairs = [];
  const usedAnd = new Set();
  const usedXor = new Set();
  pairing: for (const x of ands) {
    for (const y of xors) {
      if (usedAnd.has(x) || usedXor.has(y)) continue;
      if (x.cpu === y.cpu || x.owner === y.owner) continue;
      if (x.author && y.author && x.author === y.author) continue;
      pairs.push([x, y]);
      usedAnd.add(x);
      usedXor.add(y);
      if (pairs.length >= 6) break pairing;
    }
  }
  L.push(
    "**AND + XOR pairs on different processors with different owners (and different authors where known), each module used once**",
    "",
    ...(pairs.length
      ? pairs.map(([x, y]) => `- AND ${fmt(x)}; XOR ${fmt(y)}`)
      : ["- none found"]),
    "",
  );
  const crossRef = (x) => x.refs.some((r) => r.crossOwner || r.crossAuthor);
  const combParents = refParents.filter((x) => x.nState === 0 && crossRef(x));
  const seqParents = refParents.filter((x) => x.nState > 0 && crossRef(x));
  const ttStatus = (x) =>
    x.truthTableMatch === true
      ? `truth table verified (${x.functions?.join(" / ")})`
      : x.truthTableMatch === false
        ? "TRUTH TABLE MISMATCH"
        : `truth table not computed: ${x.truthTableSkip ?? x.truthTableLocalError ?? "n/a"}`;
  L.push(
    `**Combinational deployed parents that REF a child with a different owner or author (${combParents.length})**`,
    "",
    ...(combParents.length
      ? combParents.map(
          (x) =>
            `- ${mdEsc(cpuByAddr.get(x.cpu.toLowerCase())?.name, 24)} [${x.cpuIndex}] \`${x.cpu}\` #${x.id}: ${x.nIn} in, ${x.nOut} out, ${x.gateCount} gates, owner \`${x.owner}\`${x.author ? `, author \`${x.author}\`` : ""}; ${ttStatus(x)}. REFs ${x.refs
              .map(
                (r) =>
                  `${mdEsc(r.cpuName, 20)} [${r.cpuIndex}] #${r.id} (owner \`${r.targetOwner}\`${r.targetAuthor ? `, author \`${r.targetAuthor}\`` : ""}, cross owner ${yn(r.crossOwner)}, cross author ${yn(r.crossAuthor)}, cross CPU ${yn(r.crossCpu)})`,
              )
              .join("; ")}`,
        )
      : ["- none found"]),
    "",
    `Sequential parents with such a child: ${seqParents.length} (eval reverts on them with "has latch: use step"; see section 7).`,
    "",
  );

  const rs = cat.rpcSurvey;
  L.push("## 11. RPC survey (from this machine)", "");
  if (!rs) {
    L.push("Skipped (SKIP_RPC_SURVEY=1).", "");
  } else {
    L.push(
      `Endpoints: ${rs.listSource} for chain ${CHAIN_ID}, plus TapeOut's \`${TAPEOUT_LOG_NODE}\`.${rs.skippedNonHttp.length ? ` Not tested (not HTTPS): ${rs.skippedNonHttp.map(code).join(", ")}.` : ""} Each eval is \`eval(1, x)\` on processor \`${REFERENCE_XOR.cpu}\` (TapeOut XOR #1) at \`latest\` with x = 0x00, 0x01, 0x02, 0x03, 0x01, timed with \`performance.now()\` around one raw fetch; call 1 includes DNS, TCP and TLS setup. Stats cover correct answers only.`,
      "",
      table(
        [
          "Endpoint",
          "chainId",
          "Head",
          "Client",
          "eval ms (each)",
          "min/median/max",
          "Correct",
          "First eval error",
        ],
        rs.endpoints.map((e) => [
          code(e.url),
          e.chainId === null ? mdEsc(e.chainIdError, 50) : String(e.chainId),
          e.head === null ? "n/a" : String(e.head),
          mdEsc(e.clientVersion ?? "n/a", 34),
          e.eval.calls
            .map((c) => (c.correct ? String(c.ms) : `x${c.ms}`))
            .join(", "),
          e.eval.okCount
            ? `${e.eval.minMs}/${e.eval.medianMs}/${e.eval.maxMs}`
            : "n/a",
          `${e.eval.okCount}/5`,
          e.eval.calls.some((c) => c.error)
            ? mdEsc(e.eval.calls.find((c) => c.error).error, 90)
            : "",
        ]),
      ),
      "",
      'An "x" before a time marks a failed or wrong answer. Distinct errors per endpoint, as returned:',
      "",
      ...rs.endpoints.flatMap((e) => {
        const errs = [
          ...new Set(
            [
              e.chainIdError,
              e.headError,
              ...e.eval.calls.map((c) => c.error),
              ...Object.values(e.archive).map((x) => x.error),
              ...e.gasCap.errors,
              ...e.getLogs.attempts.map((x) => x.error),
            ].filter(Boolean),
          ),
        ];
        return errs.length
          ? [
              `- \`${e.url}\`: ${errs
                .slice(0, 4)
                .map((m) => mdEsc(m, 300))
                .join(" / ")}`,
            ]
          : [];
      }),
      "",
      table(
        [
          "Endpoint",
          "Archive at head-1000",
          "Archive at head-1,000,000",
          "eth_call gas cap",
          "Max eth_getLogs span",
        ],
        rs.endpoints.map((e) => [
          code(e.url),
          e.archive.minus1000.ok
            ? `yes (${e.archive.minus1000.value})`
            : `no (${mdEsc(e.archive.minus1000.error ?? `got ${e.archive.minus1000.value}`, 50)})`,
          e.archive.minus1000000.ok
            ? `yes (${e.archive.minus1000000.value})`
            : `no (${mdEsc(e.archive.minus1000000.error ?? `got ${e.archive.minus1000000.value}`, 50)})`,
          e.gasCap.cap !== null
            ? `${e.gasCap.cap.toLocaleString("en-US")}; larger requests ${mdEsc(e.gasCap.oversizeRequest, 70)}`
            : mdEsc(e.gasCap.errors.join("; ") || "n/a", 60),
          e.getLogs.maxSpan
            ? String(e.getLogs.maxSpan)
            : `none (${mdEsc(e.getLogs.attempts.at(-1)?.error, 50)})`,
        ]),
      ),
      "",
      `Archive cells show factory.cpuCount() at that block; "yes" requires the value to equal the main RPC's (${rs.reference.archive.minus1000} and ${rs.reference.archive.minus1000000}). The gas cap comes from a deployless eth_call (no \`to\`) whose code returns GAS at its first opcode, sent with gas = 10,000,000,000 and again with no gas field; the intrinsic overhead (${rs.endpoints.find((e) => e.gasCap.overhead)?.gasCap.overhead ?? "n/a"} gas) is calibrated with a 1,000,000-gas call. "Clamped" means an oversized request still runs with the cap; "rejected" means the node refuses it. eth_getLogs spans tried: 100,000, 10,000, 1,000 and 100 blocks ending at the pinned block; a 429 answer is retried once after 2.5 s.`,
      "",
      "### CORS",
      "",
      `Preflight: \`curl -s -i -X OPTIONS -H 'Origin: ${ORIGIN}' -H 'Access-Control-Request-Method: POST' -H 'Access-Control-Request-Headers: content-type' <url>\`. POST: the same Origin with \`content-type: application/json\` and an eth_chainId body. A browser can call an endpoint directly only if the preflight returns 2xx with one Access-Control-Allow-Origin of \`*\` or the origin and allows the content-type header, and the POST returns an acceptable Access-Control-Allow-Origin.`,
      "",
      table(
        [
          "Endpoint",
          "Preflight status",
          "Preflight ACAO",
          "Preflight allow-headers",
          "POST status",
          "POST ACAO",
          "POST answered 0xc4",
          "Browser direct",
        ],
        rs.endpoints.map((e) => [
          code(e.url),
          String(e.cors.preflight.status || mdEsc(e.cors.preflight.error, 40)),
          e.cors.preflight.allowOrigin.length
            ? mdEsc(e.cors.preflight.allowOrigin.join(" + "), 40)
            : "none",
          mdEsc(e.cors.preflight.allowHeaders ?? "none", 40),
          String(e.cors.post.status || mdEsc(e.cors.post.error, 40)),
          e.cors.post.allowOrigin.length
            ? mdEsc(e.cors.post.allowOrigin.join(" + "), 40)
            : "none",
          yn(e.cors.postAnswered),
          yn(e.cors.browserDirect),
        ]),
      ),
      "",
    );
  }

  L.push("## 12. Limits of this scan", "");
  L.push(
    "- Owners are ERC-721 owners at the pinned block. Authors are TapedOut event authors when the log scan ran; owner and author differ after transfers.",
    `- Netlist bodies above ${NETLIST_BODY_MAX} bytes were not downloaded (their lengths come from the deployless probe), so their element counts, REF targets and local truth tables are unknown.`,
    `- Truth tables cover only combinational circuits with nIn <= ${TT_MAX_IN}, nOut <= ${TT_MAX_OUT} and flattened gateCount <= ${TT_MAX_GATES}. Sequential circuits were not stepped.`,
    "- Processor contracts are beacon proxies behind an unsealed factory, so stored netlists and eval semantics can change after this block (TAP-02 Security Considerations). Re-verify curated modules before a demo.",
    "- Processor names and symbols are untrusted strings set by their creators; they are escaped and truncated here.",
    "",
  );
  return L.join("\n");
}

function summarize(cpus, circuits) {
  const edges = circuits.flatMap((x) => x.refs ?? []);
  const fees = new Map();
  for (const c of cpus)
    if (c.tapeoutFee !== undefined && c.tapeoutFee !== null)
      fees.set(String(c.tapeoutFee), (fees.get(String(c.tapeoutFee)) ?? 0) + 1);
  const compared = circuits.filter(
    (x) => x.truthTableMatch !== null && x.truthTableMatch !== undefined,
  );
  const authorKnown = edges.filter(
    (r) => r.crossAuthor !== null && r.crossAuthor !== undefined,
  );
  return {
    cpus: cpus.length,
    cpusWithCircuits: cpus.filter((c) => (c.nextId ?? 0) > 0).length,
    cpusListed: cpus.filter((c) => c.supplyCap >= 10_000n && c.minted >= 1n)
      .length,
    circuits: circuits.length,
    combinational: circuits.filter((x) => x.nState === 0).length,
    withState: circuits.filter((x) => x.nState > 0).length,
    withLatchRecord: circuits.filter((x) => x.counts?.latch > 0).length,
    withRef: circuits.filter((x) => x.counts?.ref > 0).length,
    pureRef: circuits.filter(
      (x) => x.counts?.ref > 0 && x.counts.nand === 0 && x.counts.latch === 0,
    ).length,
    refEdges: edges.length,
    refEdgesCrossOwner: edges.filter((r) => r.crossOwner).length,
    refEdgesCrossCpu: edges.filter((r) => r.crossCpu).length,
    refEdgesCrossOwnerAndCpu: edges.filter((r) => r.crossOwner && r.crossCpu)
      .length,
    refEdgesAuthorKnown: authorKnown.length,
    refEdgesCrossAuthor: authorKnown.length
      ? authorKnown.filter((r) => r.crossAuthor).length
      : null,
    refParentsCombinational: circuits.filter(
      (x) => x.refs?.length && x.nState === 0,
    ).length,
    netlistsFetched: circuits.filter((x) => x.netlistBytes).length,
    netlistsSkipped: circuits.filter((x) => x.netlistSkipped).length,
    decoded: circuits.filter((x) => x.counts).length,
    roundTrip: circuits.filter((x) => x.roundTrip).length,
    flattenedChecked: circuits.filter((x) => x.flattenedMatch !== undefined)
      .length,
    flattenedMatch: circuits.filter((x) => x.flattenedMatch === true).length,
    decodeErrors: circuits.filter((x) => x.decodeError).length,
    truthTables: circuits.filter((x) => x.truthTableChain || x.truthTableLocal)
      .length,
    ttCompared: compared.length,
    ttMatch: compared.filter((x) => x.truthTableMatch).length,
    ttMismatch: compared.filter((x) => !x.truthTableMatch).length,
    ownerDiffersFromAuthor: circuits.filter(
      (x) => x.author && x.owner && x.author !== x.owner,
    ).length,
    tapeoutFees: [...fees.entries()].map(([fee, n]) => ({ fee, cpus: n })),
  };
}

function circuitJson(x) {
  return {
    cpuIndex: x.cpuIndex,
    cpu: x.cpu,
    id: x.id,
    nIn: x.nIn ?? null,
    nOut: x.nOut ?? null,
    nState: x.nState ?? null,
    gateCount: x.gateCount ?? null,
    owner: x.owner,
    author: x.author ?? null,
    authorSource: x.authorSource ?? null,
    tapeoutBlock: x.tapeoutBlock ?? null,
    tapeoutTx: x.tapeoutTx ?? null,
    netlistLength: x.netlistLength ?? null,
    netlistSkipped: Boolean(x.netlistSkipped),
    netlist: x.netlistBytes ? bytesToHex(x.netlistBytes) : null,
    counts: x.counts ?? null,
    roundTrip: x.roundTrip ?? null,
    wellFormed: x.wellFormed ?? null,
    decodeError: x.decodeError ?? null,
    local: x.local ?? null,
    localUnavailable: x.localUnavailable ?? null,
    flattenedMatch: x.flattenedMatch ?? null,
    refs: x.refs ?? [],
    truthTableSkip: x.truthTableSkip ?? null,
    truthTableChain: x.truthTableChain ?? null,
    truthTableLocal: x.truthTableLocal ?? null,
    truthTableLocalError: x.truthTableLocalError ?? null,
    evalErrors: x.evalErrors ?? null,
    truthTableMatch: x.truthTableMatch ?? null,
    functions: x.functions ?? null,
    errors: Object.keys(x.errors).length ? x.errors : null,
  };
}

function cpuJson(c) {
  return {
    index: c.index,
    circuits: c.circuits,
    transistors: c.transistors ?? null,
    name: c.name ?? null,
    symbol: c.symbol ?? null,
    cpuName: c.cpuName ?? null,
    cpuSymbol: c.cpuSymbol ?? null,
    creator: c.creator ?? null,
    mintPrice: c.mintPrice ?? null,
    protocolFee: c.protocolFee ?? null,
    supplyCap: c.supplyCap ?? null,
    minted: c.minted ?? null,
    nextId: c.nextId ?? null,
    tapeoutFee: c.tapeoutFee ?? null,
    listedByTapeoutApp: c.supplyCap >= 10_000n && c.minted >= 1n,
    createdBlock: c.createdBlock ?? null,
    createdTx: c.createdTx ?? null,
    createdEventCreator: c.createdEventCreator ?? null,
    errors: Object.keys(c.errors).length ? c.errors : null,
  };
}

const bigintReplacer = (_k, v) => (typeof v === "bigint" ? v.toString() : v);
// The renderer compares these two against BigInt thresholds; everything else is display-only.
const bigintReviver = (k, v) =>
  ["supplyCap", "minted"].includes(k) && typeof v === "string" ? BigInt(v) : v;

// ---------------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------------

async function main() {
  if (process.env.RENDER_ONLY === "1") {
    const jsonPath = path.join(OUT_DIR, "chain-catalog.json");
    const mdPath = path.join(OUT_DIR, "chain-catalog-summary.md");
    writeFileSync(
      mdPath,
      `${renderSummary(JSON.parse(readFileSync(jsonPath, "utf8"), bigintReviver))}\n`,
    );
    log(
      "render",
      `rewrote ${mdPath} from ${jsonPath} without any network call`,
    );
    return;
  }
  log("start", "TapeOut catalog scan on X Layer mainnet (read-only)");
  const vectorCheck = validateVectors(
    JSON.parse(readFileSync(VECTORS_PATH, "utf8")),
  );
  log(
    "vectors",
    `valid ${vectorCheck.valid.pass}/${vectorCheck.valid.total} (rows ${vectorCheck.valid.rowsPass}/${vectorCheck.valid.rows}), ill-formed rejected ${vectorCheck.illFormed.rejected}/${vectorCheck.illFormed.total} (exact reason ${vectorCheck.illFormed.exactReason}), packing ${vectorCheck.packing.pass}/${vectorCheck.packing.total}: ${vectorCheck.ok ? "PASS" : "FAIL"}`,
  );
  for (const f of vectorCheck.failures) log("vectors", `  ${f}`);
  if (!vectorCheck.ok)
    throw new Error(
      "local evaluator fails the TAP-02 vectors; refusing to scan",
    );

  const rpc = new JsonRpc(MAIN_RPC, { maxInFlight: 4, minIntervalMs: 125 });
  const pin = await pinBlock(rpc);
  log(
    "pin",
    `chainId ${pin.chainId}, head ${pin.headAtStart}, pinned block ${pin.number} (${pin.timestamp})`,
  );

  const health = {};
  const factory = await readFactory(rpc, pin.tag);
  const cpuCount = Number(factory.reads.cpuCount.value);
  log(
    "factory",
    `cpuCount ${cpuCount}, implementation ${factory.implementation}, deploy block verified: ${factory.deployBlockVerified}`,
  );

  const cpus = await readCpus(rpc, pin.tag, cpuCount, health);
  const cpuByAddr = new Map(
    cpus.filter((c) => c.circuits).map((c) => [c.circuits.toLowerCase(), c]),
  );
  log(
    "cpus",
    `${cpus.length} processors, ${cpus.reduce((n, c) => n + (c.nextId ?? 0), 0)} circuits by nextId`,
  );

  const circuits = await readCircuits(rpc, pin.tag, cpus, health);
  log("circuits", `circuitInfo/ownerOf read for ${circuits.length} circuits`);
  await readNetlistLengths(rpc, pin.tag, circuits, health);
  const big = circuits.filter((x) => x.netlistLength > NETLIST_BODY_MAX).length;
  log(
    "netlists",
    `lengths probed; ${big} bodies above ${NETLIST_BODY_MAX} bytes will be skipped`,
  );
  await readNetlistBodies(rpc, pin.tag, circuits, health);
  log(
    "netlists",
    `${circuits.filter((x) => x.netlistBytes).length} bodies fetched`,
  );

  const { resolveKey } = analyzeCircuits(circuits, cpuByAddr);
  log(
    "analyze",
    `decoded ${circuits.filter((x) => x.counts).length}, REF parents ${circuits.filter((x) => x.refs?.length).length}, decode errors ${circuits.filter((x) => x.decodeError).length}`,
  );

  const tt = await computeTruthTables(rpc, pin.tag, circuits, resolveKey);
  log(
    "truth",
    `${tt.eligible} eligible circuits, ${tt.evalCalls} eval calls, ${tt.retried} retried alone`,
  );

  let rpcSurvey = null;
  if (!SKIP_RPC_SURVEY) rpcSurvey = await surveyRpcs(rpc, pin);

  let authors = { attempted: false, notes: ["skipped (SKIP_AUTHORS=1)"] };
  if (!SKIP_AUTHORS) {
    authors = await scanAuthors(cpus, circuits, pin, rpcSurvey);
    if (authors.endpoint) {
      // Logs from a third-party node: re-read the ones that matter from the main RPC.
      authors.verify = await verifyAuthorSample(
        rpc,
        authorTargets(circuits, cpuByAddr, 60, { onlyMissing: false }),
      );
      log(
        "authors",
        `spot check against ${MAIN_RPC}: ${authors.verify.matched}/${authors.verify.checked} logs identical`,
      );
    }
    const targets = authorTargets(circuits, cpuByAddr, TARGETED_AUTHOR_MAX);
    if (targets.length) {
      log(
        "authors",
        `locating ${targets.length} key circuits' TapedOut logs by bisection on ${MAIN_RPC}`,
      );
      authors.targeted = await locateAuthorsByBisection(rpc, targets, pin);
      log(
        "authors",
        `found ${authors.targeted.found}/${authors.targeted.targets} authors in ${authors.targeted.rounds} rounds, ${authors.targeted.requests} requests`,
      );
    }
    assignCrossAuthor(circuits);
  }

  const endBlock = await rpc.request("eth_getBlockByNumber", [pin.tag, false]);
  pin.hashStable = endBlock.hash === pin.hash;

  const summary = {
    ...summarize(cpus, circuits),
    evalCalls: tt.evalCalls,
    evalRetriedAlone: tt.retried,
  };
  const catalog = {
    meta: {
      generatedAt: new Date().toISOString(),
      script: "scripts/chain-spike/scan-catalog.mjs",
      rpc: MAIN_RPC,
      pinnedBlock: pin,
      factory,
      multicall3: MULTICALL3,
      protocolWallet: PROTOCOL_WALLET,
      limits: {
        netlistBodyMaxBytes: NETLIST_BODY_MAX,
        truthTable: {
          maxIn: TT_MAX_IN,
          maxOut: TT_MAX_OUT,
          maxGates: TT_MAX_GATES,
        },
        maxRefDepth: MAX_REF_DEPTH,
      },
      truthTableFormat:
        "Array indexed by input row i (0 .. 2^nIn - 1). Input j is bit j of i, packed LSB-first into ceil(nIn/8) bytes for eval. Each entry is the packed output as hex without 0x; output k is bit k.",
      ownerSemantics:
        "owner = ownerOf(id) at the pinned block; author = TapedOut event author, null when neither the full log scan nor the targeted bisection covered the circuit (then owner is only an approximation of the author)",
      vectorCheck,
      callHealth: health,
      requestStats: { main: rpc.stats, authors: authors.requests ?? null },
    },
    summary,
    authors: { ...authors, requests: undefined },
    cpus: cpus.map(cpuJson),
    circuits: circuits.map(circuitJson),
    rpcSurvey,
  };
  mkdirSync(OUT_DIR, { recursive: true });
  const jsonPath = path.join(OUT_DIR, "chain-catalog.json");
  const mdPath = path.join(OUT_DIR, "chain-catalog-summary.md");
  writeFileSync(jsonPath, `${JSON.stringify(catalog, bigintReplacer, 1)}\n`);
  writeFileSync(
    mdPath,
    `${renderSummary(JSON.parse(JSON.stringify(catalog, bigintReplacer), bigintReviver))}\n`,
  );

  const s = summary;
  console.log("");
  console.log(
    "================ TapeOut on X Layer: scan summary ================",
  );
  console.log(
    `pinned block      ${pin.number} (${pin.timestamp}) via ${MAIN_RPC}; hash stable: ${pin.hashStable}`,
  );
  console.log(`evaluator vectors ${vectorCheck.ok ? "PASS" : "FAIL"}`);
  console.log(
    `processors        ${s.cpus} (${s.cpusWithCircuits} with circuits, ${s.cpusListed} meet the TapeOut listing rule)`,
  );
  console.log(
    `circuits          ${s.circuits}: ${s.combinational} combinational, ${s.withState} with state, ${s.withRef} with REF`,
  );
  console.log(
    `REF edges         ${s.refEdges}: ${s.refEdgesCrossOwner} cross-owner, ${s.refEdgesCrossCpu} cross-CPU, cross-author ${s.refEdgesCrossAuthor ?? "n/a"} of ${s.refEdgesAuthorKnown} known; ${s.refParentsCombinational} combinational parents`,
  );
  console.log(
    `netlists          ${s.netlistsFetched} fetched, ${s.netlistsSkipped} skipped (>16 KB); round trip ${s.roundTrip}/${s.decoded}; flattened counts ${s.flattenedMatch}/${s.flattenedChecked}`,
  );
  console.log(
    `truth tables      ${s.ttMatch}/${s.ttCompared} chain == local, ${s.ttMismatch} mismatches, ${s.evalCalls ?? tt.evalCalls} eval calls`,
  );
  const two = circuits.filter(
    (x) => x.functions && x.nIn === 2 && x.nOut === 1,
  );
  console.log(
    `2-in/1-out        ${["AND", "OR", "NAND", "NOR", "XOR", "XNOR"].map((fn) => `${fn} ${two.filter((x) => x.functions[0] === fn).length}`).join(", ")}`,
  );
  console.log(
    `authors           ${authors.endpoint ? `full scan ${authors.coverage.withAuthor}/${authors.coverage.circuits} via ${authors.endpoint}, spot check ${authors.verify?.matched}/${authors.verify?.checked}` : "no full scan (ownerOf approximation)"}${authors.targeted ? `; targeted ${authors.targeted.found}/${authors.targeted.targets} key circuits, ${circuits.filter((x) => x.author && x.author !== x.owner).length} with owner != author` : ""}`,
  );
  if (rpcSurvey) {
    for (const e of rpcSurvey.endpoints) {
      console.log(
        `rpc ${e.url.padEnd(56)} eval ${e.eval.okCount}/5 med ${String(e.eval.medianMs ?? "-").padStart(5)} ms | archive ${e.archive.minus1000000.ok ? "deep" : e.archive.minus1000.ok ? "1k" : "no"} | gas ${e.gasCap.cap ?? "-"} | logs ${e.getLogs.maxSpan} | CORS ${e.cors.browserDirect ? "ok" : "no"}`,
      );
    }
  }
  console.log(
    `requests          main ${rpc.stats.requests} (${rpc.stats.retries} retries), logs ${authors.requests?.requests ?? 0}`,
  );
  console.log(`wrote             ${jsonPath}`);
  console.log(`                  ${mdPath}`);
}

main().catch((err) => {
  console.error(`scan failed: ${err?.stack ?? err}`);
  process.exit(1);
});
