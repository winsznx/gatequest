import type { BrowserContext, Route } from "@playwright/test";
import {
  type Address,
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionData,
  encodeFunctionResult,
  type Hex,
  hexToBytes,
  isAddressEqual,
  toHex,
} from "viem";
import {
  CURATED_MODULES,
  type CuratedModule,
  resolveCuratedCircuit,
} from "../../packages/content/src/index";
import {
  type Bit,
  circuitsAbi,
  decodeNetlist,
  evaluateCombinational,
  factoryAbi,
  packBits,
  unpackBits,
  X_LAYER,
} from "../../packages/tapeout/src/index";

/**
 * A small stand-in for X Layer that the browser reaches through page routes. It answers the
 * JSON-RPC the app's TapeoutReader sends (eth_chainId, eth_call to Multicall3, the factory
 * and the processors) from the curated registry: eval runs the pinned netlist through
 * TapeOut's own evaluator, so the answer never comes from the app's cached truth table.
 * Every eth_call reports a fresh block, so two answers are always told apart by block.
 */

/** Multicall3 as the reader calls it; the selectors are the ones the reader encodes. */
const multicall3Abi = [
  {
    type: "function",
    name: "aggregate3",
    stateMutability: "payable",
    inputs: [
      {
        name: "calls",
        type: "tuple[]",
        components: [
          { name: "target", type: "address" },
          { name: "allowFailure", type: "bool" },
          { name: "callData", type: "bytes" },
        ],
      },
    ],
    outputs: [
      {
        name: "returnData",
        type: "tuple[]",
        components: [
          { name: "success", type: "bool" },
          { name: "returnData", type: "bytes" },
        ],
      },
    ],
  },
  {
    type: "function",
    name: "getBlockNumber",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "blockNumber", type: "uint256" }],
  },
] as const;

const GET_BLOCK_NUMBER = encodeFunctionData({
  abi: multicall3Abi,
  functionName: "getBlockNumber",
});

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

/**
 * A circuit outside the curated registry, on a processor the factory registered. Its eval runs
 * its netlist unless `answer` says otherwise, which stands for a processor whose answers
 * differ from the netlist it stores.
 */
export interface FakeCircuit {
  cpu: Address;
  id: bigint;
  nIn: number;
  nOut: number;
  gateCount: number;
  netlist: Hex;
  owner: Address;
  answer?: (inputs: readonly Bit[]) => Bit[];
}

export interface FakeChainOptions {
  /** The block the first eth_call reports. */
  firstBlock?: bigint;
  /** Milliseconds to wait before answering. */
  delayMs?: (request: ChainRequest) => number;
  /** Fail instead of answering. */
  fail?: (request: ChainRequest) => ChainFailure | undefined;
  /** Circuits served besides the curated ones. */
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

/** What eth_call serves for one circuit: its pins, its netlist, its owner and its eval. */
interface ServedCircuit {
  nIn: number;
  nOut: number;
  nState: number;
  gateCount: number;
  netlist: Hex;
  owner: Address;
  evaluate: (inputs: readonly Bit[]) => Bit[];
}

function curatedAt(cpu: Address, id: bigint): CuratedModule | undefined {
  return CURATED_MODULES.find(
    (module) =>
      isAddressEqual(module.cpu, cpu) && module.circuitId === id.toString(),
  );
}

function isProcessor(cpu: Address): boolean {
  return CURATED_MODULES.some((module) => isAddressEqual(module.cpu, cpu));
}

/** A netlist run by TapeOut's evaluator, with REFs to curated circuits resolved. */
function runNetlist(netlist: Hex, nIn: number, nOut: number) {
  return (inputs: readonly Bit[]): Bit[] =>
    evaluateCombinational(
      {
        nIn,
        nOut,
        elements: decodeNetlist(hexToBytes(netlist), nIn),
      },
      inputs,
      resolveCuratedCircuit,
    );
}

/** Error(string) revert data, as a processor reverts with require(..., reason). */
function revertData(reason: string): Hex {
  return `0x08c379a0${encodeAbiParameters([{ type: "string" }], [reason]).slice(2)}`;
}

class Revert extends Error {
  constructor(readonly reason: string) {
    super(`execution reverted: ${reason}`);
  }
}

function decodeEval(cpu: Address, data: Hex): EvalCall | undefined {
  const decoded = decodeFunctionData({ abi: circuitsAbi, data });
  if (decoded.functionName !== "eval") return undefined;
  const [id, inputs] = decoded.args;
  return { cpu, id, inputs };
}

function describeCall(method: string, params: readonly unknown[]): ChainCall {
  if (method === "eth_chainId") return { kind: "chainId" };
  if (method === "eth_blockNumber") return { kind: "blockNumber" };
  if (method !== "eth_call") return { kind: "other", method };
  const [request] = params as [{ to: Address; data: Hex }];
  if (isAddressEqual(request.to, X_LAYER.multicall3)) {
    const decoded = decodeFunctionData({
      abi: multicall3Abi,
      data: request.data,
    });
    if (decoded.functionName !== "aggregate3") return { kind: "other", method };
    const [calls] = decoded.args;
    const evals = calls.flatMap((call) =>
      call.callData === GET_BLOCK_NUMBER
        ? []
        : (decodeEval(call.target, call.callData) ?? []),
    );
    return { kind: "aggregate", evals };
  }
  if (isAddressEqual(request.to, X_LAYER.factory)) {
    const decoded = decodeFunctionData({ abi: factoryAbi, data: request.data });
    if (decoded.functionName === "isCPU") {
      return { kind: "isCPU", cpu: decoded.args[0] };
    }
    return { kind: "other", method };
  }
  const decoded = decodeFunctionData({ abi: circuitsAbi, data: request.data });
  switch (decoded.functionName) {
    case "eval": {
      const [id, inputs] = decoded.args;
      return { kind: "eval", eval: { cpu: request.to, id, inputs } };
    }
    case "circuitInfo":
    case "netlist":
    case "ownerOf":
      return {
        kind: decoded.functionName,
        cpu: request.to,
        id: decoded.args[0],
      };
    default:
      return { kind: "other", method };
  }
}

export class FakeChain {
  readonly journal: JournalEntry[] = [];
  private block: bigint;
  private failure: FakeChainOptions["fail"];
  private readonly holds: PendingHold[] = [];

  constructor(private readonly options: FakeChainOptions = {}) {
    this.block = options.firstBlock ?? 73_700_000n;
    this.failure = options.fail;
  }

  /** The circuit at (cpu, id): a curated module running its pinned netlist, or an extra one. */
  private circuitAt(cpu: Address, id: bigint): ServedCircuit | undefined {
    const extra = this.options.circuits?.find(
      (circuit) => isAddressEqual(circuit.cpu, cpu) && circuit.id === id,
    );
    if (extra) {
      return {
        ...extra,
        nState: 0,
        evaluate:
          extra.answer ?? runNetlist(extra.netlist, extra.nIn, extra.nOut),
      };
    }
    const module = curatedAt(cpu, id);
    if (module === undefined) return undefined;
    return {
      nIn: module.nIn,
      nOut: module.nOut,
      nState: module.nState,
      gateCount: module.gateCount,
      netlist: module.netlist,
      owner: module.currentOwner,
      evaluate: runNetlist(module.netlist, module.nIn, module.nOut),
    };
  }

  /** The outputs eval returns, packed LSB-first; reverts for a circuit that does not exist. */
  private evaluate(call: EvalCall): Hex {
    const circuit = this.circuitAt(call.cpu, call.id);
    if (circuit === undefined) throw new Revert("no circuit");
    const bits = unpackBits(hexToBytes(call.inputs), circuit.nIn);
    return packBits(circuit.evaluate(bits));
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
    entry: JournalEntry,
  ):
    | { result: unknown }
    | { error: { code: number; message: string; data?: Hex } } {
    try {
      switch (method) {
        case "eth_chainId":
          return { result: toHex(X_LAYER.chainId) };
        case "eth_blockNumber":
          return { result: toHex(this.block) };
        case "eth_call":
          return { result: this.call(params, entry) };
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
          error: {
            code: 3,
            message: error.message,
            data: revertData(error.reason),
          },
        };
      }
      throw error;
    }
  }

  private call(params: readonly unknown[], entry: JournalEntry): Hex {
    const [request, tag] = params as [
      { to: Address; data: Hex },
      string | undefined,
    ];
    const block =
      tag !== undefined && tag !== "latest" ? BigInt(tag) : this.nextBlock();
    entry.block = block;

    if (isAddressEqual(request.to, X_LAYER.multicall3)) {
      const decoded = decodeFunctionData({
        abi: multicall3Abi,
        data: request.data,
      });
      if (decoded.functionName !== "aggregate3")
        throw new Revert("unknown call");
      const [calls] = decoded.args;
      const results = calls.map((call) => {
        if (
          isAddressEqual(call.target, X_LAYER.multicall3) &&
          call.callData === GET_BLOCK_NUMBER
        ) {
          return {
            success: true,
            returnData: encodeFunctionResult({
              abi: multicall3Abi,
              functionName: "getBlockNumber",
              result: block,
            }),
          };
        }
        const evaluation = decodeEval(call.target, call.callData);
        if (evaluation === undefined) throw new Revert("unknown call");
        return {
          success: true,
          returnData: encodeFunctionResult({
            abi: circuitsAbi,
            functionName: "eval",
            result: this.evaluate(evaluation),
          }),
        };
      });
      return encodeFunctionResult({
        abi: multicall3Abi,
        functionName: "aggregate3",
        result: results,
      });
    }

    if (isAddressEqual(request.to, X_LAYER.factory)) {
      const decoded = decodeFunctionData({
        abi: factoryAbi,
        data: request.data,
      });
      if (decoded.functionName !== "isCPU") throw new Revert("unknown call");
      return encodeFunctionResult({
        abi: factoryAbi,
        functionName: "isCPU",
        result: isProcessor(decoded.args[0]),
      });
    }

    // An address with no code answers an eth_call with no data.
    if (!isProcessor(request.to)) return "0x";
    const decoded = decodeFunctionData({
      abi: circuitsAbi,
      data: request.data,
    });
    if (decoded.functionName === "eval") {
      const [id, inputs] = decoded.args;
      return encodeFunctionResult({
        abi: circuitsAbi,
        functionName: "eval",
        result: this.evaluate({ cpu: request.to, id, inputs }),
      });
    }
    if (
      decoded.functionName !== "circuitInfo" &&
      decoded.functionName !== "netlist" &&
      decoded.functionName !== "ownerOf"
    ) {
      throw new Revert("unknown call");
    }
    const circuit = this.circuitAt(request.to, decoded.args[0]);
    if (circuit === undefined) throw new Revert("no circuit");
    switch (decoded.functionName) {
      case "circuitInfo":
        return encodeFunctionResult({
          abi: circuitsAbi,
          functionName: "circuitInfo",
          result: [
            circuit.nIn,
            circuit.nOut,
            circuit.nState,
            circuit.gateCount,
          ],
        });
      case "netlist":
        return encodeFunctionResult({
          abi: circuitsAbi,
          functionName: "netlist",
          result: circuit.netlist,
        });
      case "ownerOf":
        return encodeFunctionResult({
          abi: circuitsAbi,
          functionName: "ownerOf",
          result: circuit.owner,
        });
    }
  }

  private nextBlock(): bigint {
    this.block += 1n;
    return this.block;
  }
}
