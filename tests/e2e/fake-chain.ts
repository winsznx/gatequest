import type { BrowserContext, Route } from "@playwright/test";
import {
  type Address,
  decodeFunctionData,
  encodeFunctionData,
  type Hex,
  isAddress,
  isAddressEqual,
  toFunctionSelector,
  toHex,
} from "viem";
import {
  circuitsAbi,
  factoryAbi,
  transistorsAbi,
  X_LAYER,
} from "../../packages/tapeout/src/index";
import { beaconAbi } from "../../packages/tapeout/src/pins";
import { E2E_SEEDS } from "./e2e-seeds";
import {
  type CallRequest,
  type FakeCircuit,
  FakeTapeout,
  GAS_PRICE,
  multicall3Abi,
  Revert,
  type SentTransaction,
} from "./fake-tapeout";

export type { FakeCircuit } from "./fake-tapeout";

/**
 * A small stand-in for X Layer that the browser reaches through page routes. It answers the
 * JSON-RPC the app sends (the TapeoutReader's reads, and the quotes and confirmations of the write
 * paths) from FakeTapeout, an in-memory TapeOut deployment: eval runs the pinned netlist through
 * TapeOut's own evaluator, so the answer never comes from the app's cached truth table. Every
 * eth_call at "latest" reports a fresh block, so two answers are always told apart by block. The
 * tests' wallet sends its transactions here too, and they are mined at once.
 */

const GET_BLOCK_NUMBER = encodeFunctionData({
  abi: multicall3Abi,
  functionName: "getBlockNumber",
});

/** Every function the fake contracts have, by selector, to name a call in the journal. */
const FUNCTION_NAMES: ReadonlyMap<string, string> = new Map(
  [...circuitsAbi, ...transistorsAbi, ...factoryAbi, ...beaconAbi].flatMap(
    (item): [string, string][] =>
      item.type === "function" ? [[toFunctionSelector(item), item.name]] : [],
  ),
);

/** One eval the app asked for: a circuit and its packed inputs. */
export interface EvalCall {
  cpu: Address;
  id: bigint;
  inputs: Hex;
}

/** What one JSON-RPC request asked, decoded. */
export type ChainCall =
  | { kind: "chainId" }
  | { kind: "blockNumber" }
  | { kind: "aggregate"; evals: EvalCall[] }
  | { kind: "eval"; eval: EvalCall }
  | { kind: "circuitInfo" | "netlist" | "ownerOf"; cpu: Address; id: bigint }
  | { kind: "isCPU"; cpu: Address }
  /** Any other eth_call, named by the function it calls ("unknown" for none of TapeOut's). */
  | { kind: "call"; to: Address; functionName: string }
  | { kind: "estimateGas"; to: Address; functionName: string }
  | { kind: "receipt"; hash: Hex }
  | { kind: "transaction"; hash: Hex }
  | { kind: "other"; method: string };

export interface ChainRequest {
  /** The endpoint the browser called, one of X_LAYER.rpcUrls. */
  endpoint: string;
  call: ChainCall;
}

export type ChainFailure =
  /** The connection is refused, as for an endpoint that is down. */
  | { kind: "unreachable" }
  /** The endpoint answers this HTTP status with an HTML body. */
  | { kind: "http"; status: number };

export interface FakeChainOptions {
  /** The block the first eth_call reports, less one. */
  firstBlock?: bigint;
  /** Milliseconds to wait before answering. */
  delayMs?: (request: ChainRequest) => number;
  /** Fail instead of answering. */
  fail?: (request: ChainRequest) => ChainFailure | undefined;
  /** Circuits served besides, or in place of, the curated and seeded ones. */
  circuits?: readonly FakeCircuit[];
}

/** A request held back until the test releases it. */
export interface Hold {
  /** Resolves with the request once one matching it arrives. */
  arrived: Promise<ChainRequest>;
  release(): void;
  /** Resolves once the released request has been answered, or dropped by the browser. */
  settled: Promise<JournalEntry>;
}

export interface JournalEntry {
  request: ChainRequest;
  /** "answered", or why not: the browser had already dropped it, or a failure was injected. */
  outcome: "answered" | "dropped" | "failed";
  /** The block an eth_call answer reported. */
  block?: bigint;
}

interface PendingHold {
  matches: (request: ChainRequest) => boolean;
  arrive: (request: ChainRequest) => void;
  released: Promise<void>;
  settle: (entry: JournalEntry) => void;
  taken: boolean;
}

type RpcReply =
  | { result: unknown }
  | { error: { code: number; message: string; data?: Hex } };

const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "600",
};

/** The X_LAYER.rpcUrls entry a request goes to, if it goes to one. */
export function endpointOf(url: URL): string | undefined {
  return X_LAYER.rpcUrls.find(
    (endpoint) => new URL(endpoint).origin === url.origin,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isHex(value: unknown): value is Hex {
  return typeof value === "string" && /^0x[0-9a-fA-F]*$/.test(value);
}

/** The call object of an eth_call or eth_estimateGas, as the app sends it. */
function callRequest(value: unknown): CallRequest {
  if (
    !isRecord(value) ||
    typeof value.to !== "string" ||
    !isAddress(value.to, { strict: false }) ||
    !isHex(value.data)
  ) {
    throw new Error(`not a call object: ${JSON.stringify(value)}`);
  }
  const from =
    typeof value.from === "string" && isAddress(value.from, { strict: false })
      ? value.from
      : undefined;
  return {
    to: value.to,
    data: value.data,
    ...(from === undefined ? {} : { from }),
    ...(isHex(value.value) ? { value: value.value } : {}),
  };
}

function functionNameOf(data: Hex): string {
  return FUNCTION_NAMES.get(data.slice(0, 10).toLowerCase()) ?? "unknown";
}

function decodeEval(cpu: Address, data: Hex): EvalCall | undefined {
  if (functionNameOf(data) !== "eval") return undefined;
  const decoded = decodeFunctionData({ abi: circuitsAbi, data });
  if (decoded.functionName !== "eval") return undefined;
  const [id, inputs] = decoded.args;
  return { cpu, id, inputs };
}

function describeEthCall(request: CallRequest): ChainCall {
  const { to, data } = request;
  const functionName = functionNameOf(data);
  if (isAddressEqual(to, X_LAYER.multicall3)) {
    const decoded = decodeFunctionData({ abi: multicall3Abi, data });
    if (decoded.functionName !== "aggregate3") {
      return { kind: "call", to, functionName: decoded.functionName };
    }
    const [calls] = decoded.args;
    const evals = calls.flatMap((call) =>
      call.callData === GET_BLOCK_NUMBER
        ? []
        : (decodeEval(call.target, call.callData) ?? []),
    );
    return { kind: "aggregate", evals };
  }
  if (isAddressEqual(to, X_LAYER.factory) && functionName === "isCPU") {
    const decoded = decodeFunctionData({ abi: factoryAbi, data });
    if (decoded.functionName === "isCPU") {
      return { kind: "isCPU", cpu: decoded.args[0] };
    }
  }
  if (
    functionName === "eval" ||
    functionName === "circuitInfo" ||
    functionName === "netlist" ||
    functionName === "ownerOf"
  ) {
    const decoded = decodeFunctionData({ abi: circuitsAbi, data });
    switch (decoded.functionName) {
      case "eval": {
        const [id, inputs] = decoded.args;
        return { kind: "eval", eval: { cpu: to, id, inputs } };
      }
      case "circuitInfo":
      case "netlist":
      case "ownerOf":
        return { kind: decoded.functionName, cpu: to, id: decoded.args[0] };
      default:
        break;
    }
  }
  return { kind: "call", to, functionName };
}

function describeCall(method: string, params: readonly unknown[]): ChainCall {
  const [first] = params;
  switch (method) {
    case "eth_chainId":
      return { kind: "chainId" };
    case "eth_blockNumber":
      return { kind: "blockNumber" };
    case "eth_call":
      return describeEthCall(callRequest(first));
    case "eth_estimateGas": {
      const request = callRequest(first);
      return {
        kind: "estimateGas",
        to: request.to,
        functionName: functionNameOf(request.data),
      };
    }
    case "eth_getTransactionReceipt":
      return isHex(first)
        ? { kind: "receipt", hash: first }
        : { kind: "other", method };
    case "eth_getTransactionByHash":
      return isHex(first)
        ? { kind: "transaction", hash: first }
        : { kind: "other", method };
    default:
      return { kind: "other", method };
  }
}

export class FakeChain {
  readonly journal: JournalEntry[] = [];
  /** The TapeOut deployment behind the answers, which a test can change or inspect. */
  readonly tapeout: FakeTapeout;
  private failure: FakeChainOptions["fail"];
  private readonly holds: PendingHold[] = [];

  constructor(private readonly options: FakeChainOptions = {}) {
    this.tapeout = new FakeTapeout({
      firstBlock: options.firstBlock ?? 73_700_000n,
      seeds: E2E_SEEDS,
      ...(options.circuits ? { circuits: options.circuits } : {}),
    });
    this.failure = options.fail;
  }

  /** Routes every X Layer RPC endpoint of the context to this chain. */
  async install(context: BrowserContext): Promise<void> {
    await context.route(
      (url) => endpointOf(url) !== undefined,
      (route) =>
        this.handle(route, endpointOf(new URL(route.request().url())) ?? ""),
    );
  }

  /** Holds back the next request that matches until release() is called. */
  hold(matches: (request: ChainRequest) => boolean): Hold {
    let arrive: (request: ChainRequest) => void = () => undefined;
    let release: () => void = () => undefined;
    let settle: (entry: JournalEntry) => void = () => undefined;
    const arrived = new Promise<ChainRequest>((resolve) => {
      arrive = resolve;
    });
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const settled = new Promise<JournalEntry>((resolve) => {
      settle = resolve;
    });
    this.holds.push({ matches, arrive, released, settle, taken: false });
    return { arrived, release, settled };
  }

  /** Makes requests fail from now on, or answer again with undefined. */
  setFailure(rule: FakeChainOptions["fail"]): void {
    this.failure = rule;
  }

  /** Every eval the browser asked for, in the order the requests arrived. */
  evals(): EvalCall[] {
    return this.journal.flatMap(({ request: { call } }) => {
      if (call.kind === "aggregate") return call.evals;
      return call.kind === "eval" ? [call.eval] : [];
    });
  }

  // ------------------------------------------------------------ what the tests' wallet asks

  /** The chain a wallet on this network reports. */
  chainId(): number {
    return X_LAYER.chainId;
  }

  /**
   * A JSON-RPC request from the tests' wallet, which reaches the chain directly rather than
   * through the page: eth_sendTransaction mines the transaction at once. The browser's own
   * requests are journaled; these are not.
   */
  async request(method: string, params: readonly unknown[]): Promise<unknown> {
    const reply = this.answer(method, params);
    if ("error" in reply)
      throw new RpcError(reply.error.code, reply.error.message);
    return reply.result;
  }

  // ------------------------------------------------------------------------- JSON-RPC

  private async handle(route: Route, endpoint: string): Promise<void> {
    const request = route.request();
    if (request.method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers: CORS_HEADERS });
      return;
    }
    const body = request.postDataJSON() as {
      id: number;
      method: string;
      params?: unknown[];
    };
    const chainRequest: ChainRequest = {
      endpoint,
      call: describeCall(body.method, body.params ?? []),
    };
    const entry: JournalEntry = { request: chainRequest, outcome: "answered" };
    this.journal.push(entry);

    const hold = this.holds.find(
      (candidate) => !candidate.taken && candidate.matches(chainRequest),
    );
    if (hold) {
      hold.taken = true;
      hold.arrive(chainRequest);
      await hold.released;
    }
    const delay = this.options.delayMs?.(chainRequest) ?? 0;
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));

    const failure = this.failure?.(chainRequest);
    if (failure) {
      entry.outcome = "failed";
      await this.settle(entry, () =>
        failure.kind === "unreachable"
          ? route.abort("connectionrefused")
          : route.fulfill({
              status: failure.status,
              headers: { ...CORS_HEADERS, "content-type": "text/html" },
              body: `<html><body>${failure.status}</body></html>`,
            }),
      );
    } else {
      const reply = this.answer(body.method, body.params ?? [], entry);
      await this.settle(entry, () =>
        route.fulfill({
          status: 200,
          headers: { ...CORS_HEADERS, "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: body.id, ...reply }),
        }),
      );
    }
    hold?.settle(entry);
  }

  /** Sends the reply; a request the browser has already cancelled can't take one. */
  private async settle(
    entry: JournalEntry,
    send: () => Promise<void>,
  ): Promise<void> {
    try {
      await send();
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      entry.outcome = "dropped";
    }
  }

  private answer(
    method: string,
    params: readonly unknown[],
    entry?: JournalEntry,
  ): RpcReply {
    const { tapeout } = this;
    const [first, second] = params;
    try {
      switch (method) {
        case "eth_chainId":
          return { result: toHex(X_LAYER.chainId) };
        case "eth_blockNumber":
          return { result: toHex(tapeout.head) };
        case "eth_gasPrice":
          return { result: toHex(GAS_PRICE) };
        case "eth_call": {
          const block =
            second === undefined || second === "latest"
              ? tapeout.nextBlock()
              : tapeout.blockOf(second);
          if (entry) entry.block = block;
          return { result: tapeout.call(callRequest(first), block) };
        }
        case "eth_estimateGas":
          return {
            result: toHex(
              tapeout.estimateGas(callRequest(first), tapeout.blockOf(second)),
            ),
          };
        case "eth_getCode":
          return isHex(first)
            ? { result: tapeout.code(first, tapeout.blockOf(second)) }
            : invalidParams(method);
        case "eth_getStorageAt":
          return isHex(first) && isHex(second)
            ? { result: tapeout.storage(first, second) }
            : invalidParams(method);
        case "eth_getTransactionReceipt":
          return isHex(first)
            ? { result: tapeout.receipt(first) }
            : invalidParams(method);
        case "eth_getTransactionByHash":
          return isHex(first)
            ? { result: tapeout.transaction(first) }
            : invalidParams(method);
        case "eth_sendTransaction": {
          const tx = sentTransaction(first);
          return tx === null
            ? invalidParams(method)
            : { result: tapeout.send(tx) };
        }
        default:
          return {
            error: {
              code: -32601,
              message: `${method} is not served by the fake chain`,
            },
          };
      }
    } catch (error) {
      if (error instanceof Revert) {
        return {
          error: { code: 3, message: error.message, data: error.data },
        };
      }
      throw error;
    }
  }
}

/** A JSON-RPC error answer, thrown to the wallet as an EIP-1193 provider error would be. */
class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

/** eth_sendTransaction's transaction object, or null when it lacks a field the chain needs. */
function sentTransaction(value: unknown): SentTransaction | null {
  if (!isRecord(value)) return null;
  const { from, to, data, value: wei, gas } = value;
  if (
    typeof from !== "string" ||
    !isAddress(from, { strict: false }) ||
    typeof to !== "string" ||
    !isAddress(to, { strict: false }) ||
    !isHex(data) ||
    !isHex(wei) ||
    !isHex(gas)
  ) {
    return null;
  }
  return { from, to, data, value: BigInt(wei), gas: BigInt(gas) };
}

function invalidParams(method: string): RpcReply {
  return {
    error: { code: -32602, message: `invalid params for ${method}` },
  };
}
