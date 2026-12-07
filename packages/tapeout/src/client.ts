import { decodeFunctionResult, encodeFunctionData, hexToBytes } from "viem";
import { circuitsAbi, factoryAbi, X_LAYER } from "./chain";
import { decodeNetlist } from "./codec";
import { onNetwork, TapeoutChainError } from "./errors";
import { MAX_PINS } from "./limits";
import { isLocalHostname } from "./local-network";
import { packBits, unpackBits } from "./packing";
import { refKey, refLabel } from "./ref-key";
import {
  isEndpointFailure,
  isHexData,
  type RpcCallOptions,
  rpcRequest,
} from "./rpc";
import type {
  Address,
  Bit,
  ChainEvaluation,
  ChainNetwork,
  ChainStep,
  CircuitInfo,
  CircuitRef,
  CircuitResolver,
  Hex,
  Netlist,
  ResolvedCircuit,
  RpcAttempt,
} from "./types";

/** What every read takes. */
export interface ReadOptions {
  /** Cancels the read; it then rejects with ABORTED. */
  signal?: AbortSignal;
  /** Timeout of each request attempt, in milliseconds; defaults to the reader's. */
  timeoutMs?: number;
}

export interface EvaluateOptions extends ReadOptions {
  /** Output count. When omitted it is read with circuitInfo once per circuit and cached. */
  nOut?: number;
  /**
   * Runs every eval at this block instead of the latest one, so a reader can look at the block a
   * transaction landed in. A node that does not have the block yet refuses the read.
   */
  blockNumber?: bigint;
}

export interface StepRow {
  state: readonly Bit[];
  inputs: readonly Bit[];
}

export interface StepOptions extends ReadOptions {
  nState: number;
  nOut: number;
  /** Run every call at this block instead of the latest one. */
  blockNumber?: bigint;
}

export interface LoadClosureOptions extends ReadOptions {
  /** Most circuits to load, the root included. Defaults to 64. */
  maxCircuits?: number;
}

export interface TapeoutReaderOptions {
  /** RPC endpoints in order of preference. Defaults to X_LAYER.rpcUrls. */
  rpcUrls?: readonly string[];
  /** A single endpoint: shorthand for `rpcUrls: [rpcUrl]`. */
  rpcUrl?: string;
  /** Timeout of each request attempt, in milliseconds. */
  timeoutMs?: number;
  /**
   * Accepts loopback and private-network endpoints, such as an anvil fork of X Layer. They are
   * refused by default: a fork answers eth_chainId with 196 too, so without this nothing would
   * keep its results from being shown as X Layer's. Everything read through a session that has
   * one is marked network "local-fork".
   */
  allowLocalFork?: boolean;
}

export interface CircuitClosure {
  root: ResolvedCircuit;
  /** Resolves the root and every circuit reachable from it through REF. */
  resolve: CircuitResolver;
  /** Circuits reachable from the root through REF, deduplicated, in breadth-first order; the root is not included. */
  refs: CircuitRef[];
}

/**
 * Read-only access to TapeOut on X Layer. Each read goes to the first endpoint that answers, and
 * nothing an endpoint returns is used before its eth_chainId has been checked to be 196. A reader
 * checks each endpoint once: reads that start while the check is in flight wait for that one, and
 * it is cancelled only when every read waiting for it is. Every TapeoutChainError a reader rejects
 * with carries its network, so explainChainError names a local fork instead of X Layer.
 */
export interface TapeoutReader {
  getBlockNumber(options?: ReadOptions): Promise<bigint>;
  /** circuitInfo, read once per circuit and cached. */
  getCircuitInfo(ref: CircuitRef, options?: ReadOptions): Promise<CircuitInfo>;
  /** The netlist decoded with circuitInfo's pin counts, read once per circuit and cached. */
  getNetlist(ref: CircuitRef, options?: ReadOptions): Promise<Netlist>;
  getOwner(ref: CircuitRef, options?: ReadOptions): Promise<Address>;
  /** factory.isCPU, asked once per processor and cached. */
  isRegisteredCpu(cpu: Address, options?: ReadOptions): Promise<boolean>;
  getTapeoutFee(cpu: Address, options?: ReadOptions): Promise<bigint>;
  /**
   * name() of a processor, read once per processor and cached. Names are free text that anyone can
   * copy, so identify a processor by its address. This does not ask the factory whether cpu is
   * registered; isRegisteredCpu does.
   */
  getProcessorName(cpu: Address, options?: ReadOptions): Promise<string>;
  /** One `eval` bundled with getBlockNumber() through Multicall3, so the block is exact. */
  evaluate(
    ref: CircuitRef,
    inputs: readonly Bit[],
    options?: EvaluateOptions,
  ): Promise<ChainEvaluation>;
  /**
   * Many `eval`s through Multicall3, at most 32 per eth_call. Calls after the first are pinned to
   * the block the first one ran at, so every row is read at one block. Calls the node's gas cap
   * refuses are halved; a row that fits in no call fails with EVAL_TOO_LARGE.
   */
  evaluateMany(
    ref: CircuitRef,
    rows: readonly (readonly Bit[])[],
    options?: EvaluateOptions,
  ): Promise<ChainEvaluation[]>;
  /**
   * Many `step(id, state, inputs)` calls through Multicall3, batched and pinned to one block like
   * evaluateMany. step is a read: the state goes in with each call and nothing is stored on chain.
   */
  stepMany(
    ref: CircuitRef,
    rows: readonly StepRow[],
    options: StepOptions,
  ): Promise<ChainStep[]>;
  /**
   * Reads a circuit and, recursively, every circuit it REFs, so it can be checked and evaluated
   * locally. Nothing is read from a processor the TapeOut factory has not registered: such a root
   * is refused with REF_NOT_CPU, and such a REF target is left out of `resolve`, so checkNetlist
   * reports it as unresolved, as tapeout would revert on it.
   */
  loadClosure(
    ref: CircuitRef,
    options?: LoadClosureOptions,
  ): Promise<CircuitClosure>;
}

export const DEFAULT_RPC_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_CIRCUITS = 64;
/**
 * Most evals one aggregate3 call carries. 32 evals of CPU #80 circuit #37 (101 NANDs) needed 7.9M
 * gas on 2026-10-18, well under the 50M eth_call cap of the X Layer RPCs; 256 needed 63M.
 */
const MAX_EVALS_PER_CALL = 32;
/** What aggregate3 reverts with when a call made with allowFailure = false fails; it hides the inner reason. */
const MULTICALL_FAILED = "Multicall3: call failed";

/** Multicall3 at X_LAYER.multicall3; selectors 0x82ad56cb and 0x42cbb15c confirmed in its bytecode on 2026-10-18. */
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

const GET_BLOCK_NUMBER_CALLDATA = encodeFunctionData({
  abi: multicall3Abi,
  functionName: "getBlockNumber",
});

interface PreparedRow {
  inputs: Bit[];
  packedInput: Hex;
  /** eval(id, packedInput), repeatable directly against the processor. */
  calldata: Hex;
}

/** Where the requests of one read go: one endpoint, with the caller's signal and timeout. */
interface Endpoint {
  url: string;
  call: RpcCallOptions;
}

/** One aggregate3 call's answer, with the eval results not yet decoded. */
interface EvalBatch {
  rows: readonly PreparedRow[];
  /** What each row's eval returned, in row order. */
  returnData: readonly Hex[];
  blockNumber: bigint;
  url: string;
  startedAt: number;
  completedAt: number;
  latencyMs: number;
}

/**
 * JSON-RPC methods a ChainSession sends on behalf of code outside the reader. All are reads; a
 * session cannot sign or broadcast anything.
 */
export type ReadMethod =
  | "eth_blockNumber"
  | "eth_call"
  | "eth_estimateGas"
  | "eth_gasPrice"
  | "eth_getCode"
  | "eth_getStorageAt"
  | "eth_getTransactionByHash"
  | "eth_getTransactionReceipt";

export interface ChainSessionOptions extends TapeoutReaderOptions {
  /** Cancels every request of the session, the reader's included. */
  signal?: AbortSignal;
}

/**
 * A reader plus raw reads over the same endpoints, for the calls the reader has no method for
 * (eth_call with a state override, eth_estimateGas, receipts). A raw read takes the same path as
 * the reader's own: endpoints in order, retries while one is overloaded, and the eth_chainId check
 * before anything an endpoint returns is used. The package exports only `createTapeoutReader`.
 */
export interface ChainSession {
  reader: TapeoutReader;
  /** "local-fork" when any endpoint is a loopback or private-network address. */
  network: ChainNetwork;
  request(
    method: ReadMethod,
    params: readonly unknown[],
    options?: ReadOptions,
  ): Promise<unknown>;
}

/** An endpoint's eth_chainId check while it is in flight, shared by every read that needs it. */
interface ChainCheck {
  done: Promise<void>;
  /** Reads waiting for it that have not been cancelled. */
  waiting: number;
  /** Stops it once every read waiting for it has been cancelled. */
  cancel: AbortController;
}

export function createTapeoutReader(
  options: TapeoutReaderOptions = {},
): TapeoutReader {
  return createChainSession(options).reader;
}

export function createChainSession(
  options: ChainSessionOptions = {},
): ChainSession {
  const rpcUrls = endpointUrls(options);
  const network = endpointsNetwork(rpcUrls);
  const defaultTimeoutMs = options.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
  assertTimeout(defaultTimeoutMs);

  const verifiedUrls = new Set<string>();
  const chainChecks = new Map<string, ChainCheck>();
  const circuitInfoCache = new Map<string, CircuitInfo>();
  const netlistCache = new Map<string, Netlist>();
  const registrationCache = new Map<string, boolean>();
  const processorNameCache = new Map<string, string>();

  const callOptions = (overrides: ReadOptions = {}): RpcCallOptions => {
    const timeoutMs = overrides.timeoutMs ?? defaultTimeoutMs;
    assertTimeout(timeoutMs);
    return {
      signal: eitherSignal(options.signal, overrides.signal),
      timeoutMs,
    };
  };

  /** Every TapeoutChainError leaving the session names the network, so its copy can too. */
  const marked = <T>(read: Promise<T>): Promise<T> =>
    read.catch((error: unknown) => {
      throw onNetwork(error, network);
    });

  const startChainCheck = (url: string, timeoutMs: number): ChainCheck => {
    const cancel = new AbortController();
    const done = rpcRequest(url, "eth_chainId", [], {
      signal: eitherSignal(options.signal, cancel.signal),
      timeoutMs,
    }).then((answer) => {
      const chainId = Number(quantity(answer, "eth_chainId"));
      if (chainId !== X_LAYER.chainId) {
        throw new TapeoutChainError(
          "WRONG_CHAIN",
          `${url} serves chain ${chainId}, not ${X_LAYER.name} (${X_LAYER.chainId}); its results are refused`,
        );
      }
      verifiedUrls.add(url);
    });
    const check: ChainCheck = { done, waiting: 0, cancel };
    const settled = (): void => {
      if (chainChecks.get(url) === check) chainChecks.delete(url);
    };
    // A failed check is forgotten, so the next read asks again; its own waiters see the failure.
    done.then(settled, settled);
    chainChecks.set(url, check);
    return check;
  };

  /**
   * Resolves once the endpoint is known to serve chain 196. Reads share one check per endpoint
   * while it is in flight; a read that is cancelled stops waiting for it, and the check stops
   * when no read is left waiting.
   */
  const ensureChain = ({ url, call }: Endpoint): Promise<void> => {
    if (verifiedUrls.has(url)) return Promise.resolve();
    const { signal } = call;
    if (signal?.aborted) {
      return Promise.reject(
        new TapeoutChainError(
          "ABORTED",
          "eth_chainId was cancelled before it was sent",
          { cause: signal.reason },
        ),
      );
    }
    const check = chainChecks.get(url) ?? startChainCheck(url, call.timeoutMs);
    // A read without a signal cannot be cancelled, so it keeps the check running until it settles.
    check.waiting += 1;
    if (signal === undefined) return check.done;
    return new Promise<void>((resolve, reject) => {
      const stopWaiting = (): void => {
        signal.removeEventListener("abort", onAbort);
      };
      const onAbort = (): void => {
        check.waiting -= 1;
        if (check.waiting === 0 && chainChecks.get(url) === check) {
          chainChecks.delete(url);
          check.cancel.abort(signal.reason);
        }
        reject(
          new TapeoutChainError("ABORTED", "eth_chainId was cancelled", {
            cause: signal.reason,
          }),
        );
      };
      signal.addEventListener("abort", onAbort, { once: true });
      check.done.then(
        () => {
          stopWaiting();
          resolve();
        },
        (error: unknown) => {
          stopWaiting();
          reject(error);
        },
      );
    });
  };

  /**
   * Runs `read` against the endpoints in order until one answers. Next to it runs that endpoint's
   * chain check (a no-op once it has passed), and a chain failure wins, so nothing read from
   * another chain is ever returned or cached. Only an endpoint that gave no answer (unreachable,
   * timed out, or still overloaded after its retries) hands the whole read to the next one; any
   * other failure, a cancellation included, is final.
   */
  const withEndpoint = async <T>(
    call: RpcCallOptions,
    read: (endpoint: Endpoint) => Promise<T>,
  ): Promise<T> => {
    let failure: unknown;
    for (const url of rpcUrls) {
      const endpoint = { url, call };
      const [chain, value] = await Promise.allSettled([
        ensureChain(endpoint),
        read(endpoint),
      ]);
      if (chain.status === "rejected") failure = chain.reason;
      else if (value.status === "rejected") failure = value.reason;
      else return value.value;
      if (!isEndpointFailure(failure)) throw failure;
    }
    throw failure;
  };

  const ethCall = async (
    { url, call }: Endpoint,
    to: Address,
    data: Hex,
    block?: bigint,
  ): Promise<Hex> => {
    const result = await rpcRequest(
      url,
      "eth_call",
      [
        { to, data },
        block === undefined ? "latest" : `0x${block.toString(16)}`,
      ],
      call,
    );
    if (!isHexData(result)) {
      throw new TapeoutChainError(
        "RPC_ERROR",
        `eth_call to ${to} returned something other than hex bytes`,
      );
    }
    return result;
  };

  /** eth_call to a processor. An address without code answers with no data: there is no such circuit. */
  const processorCall = async (
    endpoint: Endpoint,
    cpu: Address,
    data: Hex,
    what: string,
    block?: bigint,
  ): Promise<Hex> => {
    const result = await ethCall(endpoint, cpu, data, block);
    if (result === "0x") {
      throw new TapeoutChainError(
        "CIRCUIT_NOT_FOUND",
        `${cpu} returned no data for ${what}; it is not a TapeOut processor`,
      );
    }
    return result;
  };

  const readCircuitInfo = async (
    ref: CircuitRef,
    endpoint: Endpoint,
    block?: bigint,
  ): Promise<CircuitInfo> => {
    const data = encodeFunctionData({
      abi: circuitsAbi,
      functionName: "circuitInfo",
      args: [ref.id],
    });
    const result = await processorCall(
      endpoint,
      ref.cpu,
      data,
      "circuitInfo",
      block,
    );
    const [nIn, nOut, nState, gateCount] = decodeResult("circuitInfo", () =>
      decodeFunctionResult({
        abi: circuitsAbi,
        functionName: "circuitInfo",
        data: result,
      }),
    );
    return { nIn, nOut, nState, gateCount };
  };

  const readNetlistBytes = async (
    ref: CircuitRef,
    endpoint: Endpoint,
  ): Promise<Hex> => {
    const data = encodeFunctionData({
      abi: circuitsAbi,
      functionName: "netlist",
      args: [ref.id],
    });
    const result = await processorCall(endpoint, ref.cpu, data, "netlist");
    return decodeResult("netlist", () =>
      decodeFunctionResult({
        abi: circuitsAbi,
        functionName: "netlist",
        data: result,
      }),
    );
  };

  const getCircuitInfo = async (
    ref: CircuitRef,
    call: RpcCallOptions,
  ): Promise<CircuitInfo> => {
    const key = refKey(ref);
    const cached = circuitInfoCache.get(key);
    if (cached) return cached;
    const info = await withEndpoint(call, (endpoint) =>
      readCircuitInfo(ref, endpoint),
    );
    circuitInfoCache.set(key, info);
    return info;
  };

  const getNetlist = async (
    ref: CircuitRef,
    call: RpcCallOptions,
  ): Promise<Netlist> => {
    const key = refKey(ref);
    const cached = netlistCache.get(key);
    if (cached) return cached;
    const known = circuitInfoCache.get(key);
    const [info, bytes] = await withEndpoint(call, (endpoint) =>
      Promise.all([
        known ?? readCircuitInfo(ref, endpoint),
        readNetlistBytes(ref, endpoint),
      ]),
    );
    const netlist = {
      nIn: info.nIn,
      nOut: info.nOut,
      elements: decodeNetlist(hexToBytes(bytes), info.nIn),
    };
    circuitInfoCache.set(key, info);
    netlistCache.set(key, netlist);
    return netlist;
  };

  /** factory.isCPU, asked once per processor per reader. */
  const isRegisteredCpu = async (
    cpu: Address,
    call: RpcCallOptions,
  ): Promise<boolean> => {
    const key = cpu.toLowerCase();
    const cached = registrationCache.get(key);
    if (cached !== undefined) return cached;
    const registered = await withEndpoint(call, async (endpoint) => {
      const data = encodeFunctionData({
        abi: factoryAbi,
        functionName: "isCPU",
        args: [cpu],
      });
      const result = await ethCall(endpoint, X_LAYER.factory, data);
      return decodeResult("isCPU", () =>
        decodeFunctionResult({
          abi: factoryAbi,
          functionName: "isCPU",
          data: result,
        }),
      );
    });
    registrationCache.set(key, registered);
    return registered;
  };

  /** name() of a processor, read once per processor per reader. */
  const getProcessorName = async (
    cpu: Address,
    call: RpcCallOptions,
  ): Promise<string> => {
    const key = cpu.toLowerCase();
    const cached = processorNameCache.get(key);
    if (cached !== undefined) return cached;
    const name = await withEndpoint(call, async (endpoint) => {
      const data = encodeFunctionData({
        abi: circuitsAbi,
        functionName: "name",
      });
      const result = await processorCall(endpoint, cpu, data, "name");
      return decodeResult("name", () =>
        decodeFunctionResult({
          abi: circuitsAbi,
          functionName: "name",
          data: result,
        }),
      );
    });
    processorNameCache.set(key, name);
    return name;
  };

  /** One aggregate3 eth_call: getBlockNumber(), then each row's eval, at `block` or the latest one. */
  const aggregateEvals = async (
    ref: CircuitRef,
    rows: readonly PreparedRow[],
    block: bigint | undefined,
    endpoint: Endpoint,
  ): Promise<EvalBatch> => {
    const aggregate = encodeFunctionData({
      abi: multicall3Abi,
      functionName: "aggregate3",
      args: [
        [
          {
            target: X_LAYER.multicall3,
            allowFailure: false,
            callData: GET_BLOCK_NUMBER_CALLDATA,
          },
          ...rows.map((row) => ({
            target: ref.cpu,
            allowFailure: false,
            callData: row.calldata,
          })),
        ],
      ],
    });
    const startedAt = Date.now();
    const started = performance.now();
    const result = await ethCall(
      endpoint,
      X_LAYER.multicall3,
      aggregate,
      block,
    );
    const latencyMs = performance.now() - started;
    const completedAt = Date.now();

    const [blockCall, ...evalCalls] = decodeResult("aggregate3", () =>
      decodeFunctionResult({
        abi: multicall3Abi,
        functionName: "aggregate3",
        data: result,
      }),
    );
    if (!blockCall || evalCalls.length !== rows.length) {
      throw new TapeoutChainError(
        "UNKNOWN",
        `aggregate3 returned ${evalCalls.length + 1} results for ${rows.length + 1} calls`,
      );
    }
    const blockNumber = decodeResult("getBlockNumber", () =>
      decodeFunctionResult({
        abi: multicall3Abi,
        functionName: "getBlockNumber",
        data: blockCall.returnData,
      }),
    );
    if (block !== undefined && blockNumber !== block) {
      throw new TapeoutChainError(
        "RPC_ERROR",
        `${endpoint.url} ran an eth_call pinned to block ${block} at block ${blockNumber}`,
      );
    }
    return {
      rows,
      returnData: evalCalls.map((evalCall) => evalCall.returnData),
      blockNumber,
      url: endpoint.url,
      startedAt,
      completedAt,
      latencyMs,
    };
  };

  /**
   * aggregate3 replaces a failing call's revert reason with its own, so the first row of a refused
   * batch is asked again directly, at the same block. If the processor answers it, the batch was
   * refused only because it needs more gas than the node lets one eth_call use, and this returns
   * so the caller can halve it; a single row that still does not fit is EVAL_TOO_LARGE.
   */
  const explainRefusal = async (
    ref: CircuitRef,
    batch: readonly PreparedRow[],
    block: bigint | undefined,
    endpoint: Endpoint,
    error: unknown,
  ): Promise<void> => {
    const [first] = batch;
    if (
      first === undefined ||
      !(error instanceof TapeoutChainError) ||
      error.revertReason !== MULTICALL_FAILED
    ) {
      throw error;
    }
    try {
      await ethCall(endpoint, ref.cpu, first.calldata, block);
    } catch (direct) {
      if (!isOutOfGas(direct)) throw direct;
      throw new TapeoutChainError(
        "EVAL_TOO_LARGE",
        `one eval of ${refLabel(ref)} needs more gas than ${endpoint.url} lets an eth_call use`,
        { cause: direct },
      );
    }
    if (batch.length === 1) {
      throw new TapeoutChainError(
        "EVAL_TOO_LARGE",
        `one eval of ${refLabel(ref)} fits in ${endpoint.url}'s eth_call gas cap on its own, but not inside aggregate3`,
        { cause: error },
      );
    }
  };

  /**
   * Evaluates `rows` in aggregate3 calls of at most MAX_EVALS_PER_CALL evals, one after another.
   * The first call runs at `pinnedBlock`, or at the latest block when there is none, and the others
   * at the block it reported, so every row is read at one block. When the gas cap refuses a call,
   * it and every later call are cut to half its size.
   */
  const evalBatches = async (
    ref: CircuitRef,
    rows: readonly PreparedRow[],
    endpoint: Endpoint,
    pinnedBlock: bigint | undefined,
  ): Promise<EvalBatch[]> => {
    const batches: EvalBatch[] = [];
    let size = MAX_EVALS_PER_CALL;
    let start = 0;
    while (start < rows.length) {
      const batch = rows.slice(start, start + size);
      const block = pinnedBlock ?? batches[0]?.blockNumber;
      try {
        batches.push(await aggregateEvals(ref, batch, block, endpoint));
        start += batch.length;
      } catch (error) {
        await explainRefusal(ref, batch, block, endpoint, error);
        size = Math.ceil(batch.length / 2);
      }
    }
    return batches;
  };

  const evaluateMany = async (
    ref: CircuitRef,
    rows: readonly (readonly Bit[])[],
    evaluateOptions: EvaluateOptions = {},
  ): Promise<ChainEvaluation[]> => {
    if (rows.length === 0) return [];
    const call = callOptions(evaluateOptions);
    const key = refKey(ref);
    const knownNOut =
      evaluateOptions.nOut === undefined
        ? circuitInfoCache.get(key)?.nOut
        : assertOutputCount(evaluateOptions.nOut);
    const prepared = rows.map((row): PreparedRow => {
      const inputs = [...row];
      const packedInput = packBits(inputs);
      const calldata = encodeFunctionData({
        abi: circuitsAbi,
        functionName: "eval",
        args: [ref.id, packedInput],
      });
      return { inputs, packedInput, calldata };
    });

    const { blockNumber } = evaluateOptions;
    const sent: RpcAttempt[] = [];
    const { info, batches } = await withEndpoint(call, async (endpoint) => {
      const evalEndpoint: Endpoint = {
        url: endpoint.url,
        call: {
          ...endpoint.call,
          onAttempt: (attempt) => {
            sent.push(attempt);
          },
        },
      };
      const [infoResult, batchesResult] = await Promise.allSettled([
        knownNOut === undefined
          ? readCircuitInfo(ref, endpoint, blockNumber)
          : Promise.resolve(undefined),
        evalBatches(ref, prepared, evalEndpoint, blockNumber),
      ]);
      if (infoResult.status === "rejected") throw infoResult.reason;
      if (batchesResult.status === "rejected") throw batchesResult.reason;
      return { info: infoResult.value, batches: batchesResult.value };
    });
    if (info) circuitInfoCache.set(key, info);
    const nOut = knownNOut ?? info?.nOut;
    if (nOut === undefined)
      throw new TapeoutChainError(
        "UNKNOWN",
        `no output count for ${refLabel(ref)}`,
      );
    const attempts: readonly RpcAttempt[] = Object.freeze(
      sent.map((attempt) => Object.freeze(attempt)),
    );
    return batches.flatMap((batch) =>
      decodeEvaluations(ref, batch, nOut, network, attempts),
    );
  };

  const stepMany = async (
    ref: CircuitRef,
    rows: readonly StepRow[],
    stepOptions: StepOptions,
  ): Promise<ChainStep[]> => {
    if (rows.length === 0) return [];
    const nState = assertOutputCount(stepOptions.nState);
    const nOut = assertOutputCount(stepOptions.nOut);
    const call = callOptions(stepOptions);
    const prepared = rows.map((row): PreparedRow => {
      const inputs = [...row.inputs];
      const packedInput = packBits(inputs);
      const calldata = encodeFunctionData({
        abi: circuitsAbi,
        functionName: "step",
        args: [ref.id, packBits([...row.state]), packedInput],
      });
      return { inputs, packedInput, calldata };
    });
    const batches = await withEndpoint(call, (endpoint) =>
      evalBatches(ref, prepared, endpoint, stepOptions.blockNumber),
    );
    let next = 0;
    return batches.flatMap((batch) =>
      batch.rows.map((row, index): ChainStep => {
        const source = rows[next];
        next += 1;
        const returnData = batch.returnData[index] ?? "0x";
        if (source === undefined || returnData === "0x") {
          throw new TapeoutChainError(
            "CIRCUIT_NOT_FOUND",
            `${ref.cpu} returned no data for step; it is not a TapeOut processor`,
          );
        }
        const [packedState, packedOutput] = decodeResult("step", () =>
          decodeFunctionResult({
            abi: circuitsAbi,
            functionName: "step",
            data: returnData,
          }),
        );
        return {
          chainId: X_LAYER.chainId,
          network,
          cpu: ref.cpu,
          id: ref.id,
          state: [...source.state],
          inputs: row.inputs,
          newState: unpackBits(packedState, nState),
          outputs: unpackBits(packedOutput, nOut),
          blockNumber: batch.blockNumber,
          rpcUrl: batch.url,
          calldata: row.calldata,
          latencyMs: batch.latencyMs,
        };
      }),
    );
  };

  /** The lowercased addresses among `cpus` that the factory has registered. */
  const registeredAmong = async (
    cpus: readonly Address[],
    call: RpcCallOptions,
  ): Promise<Set<string>> => {
    const distinct = [
      ...new Map(cpus.map((cpu) => [cpu.toLowerCase(), cpu])).values(),
    ];
    const answers = await Promise.all(
      distinct.map(async (cpu) => ({
        cpu: cpu.toLowerCase(),
        registered: await isRegisteredCpu(cpu, call),
      })),
    );
    return new Set(
      answers.filter((answer) => answer.registered).map(({ cpu }) => cpu),
    );
  };

  const loadClosure = async (
    ref: CircuitRef,
    { maxCircuits = DEFAULT_MAX_CIRCUITS, ...readOptions }: LoadClosureOptions,
  ): Promise<CircuitClosure> => {
    if (!Number.isInteger(maxCircuits) || maxCircuits < 1) {
      throw new RangeError(
        `maxCircuits must be a positive integer, got ${maxCircuits}`,
      );
    }
    const call = callOptions(readOptions);
    if (!(await isRegisteredCpu(ref.cpu, call))) {
      throw new TapeoutChainError(
        "REF_NOT_CPU",
        `${refLabel(ref)} is on ${ref.cpu}, which the TapeOut factory has not registered as a processor`,
      );
    }
    const circuits = new Map<string, ResolvedCircuit>();
    const refs: CircuitRef[] = [];
    const seen = new Set([refKey(ref)]);
    let frontier: CircuitRef[] = [ref];

    while (frontier.length > 0) {
      const level = await Promise.all(
        frontier.map(async (member) => {
          const netlist = await getNetlist(member, call);
          const { nState } = await getCircuitInfo(member, call);
          return { member, circuit: { ...netlist, nState } };
        }),
      );
      const children = level.flatMap(({ circuit }) =>
        circuit.elements.flatMap((element) =>
          element.op === "REF" ? [{ cpu: element.cpu, id: element.id }] : [],
        ),
      );
      const registered = await registeredAmong(
        children.map((child) => child.cpu),
        call,
      );
      for (const { member, circuit } of level) {
        circuits.set(refKey(member), circuit);
      }
      const next: CircuitRef[] = [];
      for (const child of children) {
        const key = refKey(child);
        if (seen.has(key) || !registered.has(child.cpu.toLowerCase())) continue;
        if (seen.size >= maxCircuits) {
          throw new TapeoutChainError(
            "CLOSURE_TOO_LARGE",
            `${refLabel(ref)} needs more than ${maxCircuits} circuits, itself included`,
          );
        }
        seen.add(key);
        refs.push(child);
        next.push(child);
      }
      frontier = next;
    }

    const root = circuits.get(refKey(ref));
    if (!root)
      throw new TapeoutChainError("UNKNOWN", `${refLabel(ref)} was not loaded`);
    return { root, resolve: (target) => circuits.get(refKey(target)), refs };
  };

  const getBlockNumber = (call: RpcCallOptions): Promise<bigint> =>
    withEndpoint(call, async ({ url }) =>
      quantity(
        await rpcRequest(url, "eth_blockNumber", [], call),
        "eth_blockNumber",
      ),
    );

  const getOwner = (ref: CircuitRef, call: RpcCallOptions): Promise<Address> =>
    withEndpoint(call, async (endpoint) => {
      const data = encodeFunctionData({
        abi: circuitsAbi,
        functionName: "ownerOf",
        args: [ref.id],
      });
      const result = await processorCall(endpoint, ref.cpu, data, "ownerOf");
      return decodeResult("ownerOf", () =>
        decodeFunctionResult({
          abi: circuitsAbi,
          functionName: "ownerOf",
          data: result,
        }),
      );
    });

  const getTapeoutFee = (cpu: Address, call: RpcCallOptions): Promise<bigint> =>
    withEndpoint(call, async (endpoint) => {
      const data = encodeFunctionData({
        abi: circuitsAbi,
        functionName: "TAPEOUT_FEE",
      });
      const result = await processorCall(endpoint, cpu, data, "TAPEOUT_FEE");
      return decodeResult("TAPEOUT_FEE", () =>
        decodeFunctionResult({
          abi: circuitsAbi,
          functionName: "TAPEOUT_FEE",
          data: result,
        }),
      );
    });

  const evaluate = async (
    ref: CircuitRef,
    inputs: readonly Bit[],
    evaluateOptions?: EvaluateOptions,
  ): Promise<ChainEvaluation> => {
    const [evaluation] = await evaluateMany(ref, [inputs], evaluateOptions);
    if (!evaluation)
      throw new TapeoutChainError(
        "UNKNOWN",
        `no eval result for ${refLabel(ref)}`,
      );
    return evaluation;
  };

  const reader: TapeoutReader = {
    getBlockNumber: (readOptions) =>
      marked(getBlockNumber(callOptions(readOptions))),
    getCircuitInfo: (ref, readOptions) =>
      marked(getCircuitInfo(ref, callOptions(readOptions))),
    getNetlist: (ref, readOptions) =>
      marked(getNetlist(ref, callOptions(readOptions))),
    getOwner: (ref, readOptions) =>
      marked(getOwner(ref, callOptions(readOptions))),
    isRegisteredCpu: (cpu, readOptions) =>
      marked(isRegisteredCpu(cpu, callOptions(readOptions))),
    getTapeoutFee: (cpu, readOptions) =>
      marked(getTapeoutFee(cpu, callOptions(readOptions))),
    getProcessorName: (cpu, readOptions) =>
      marked(getProcessorName(cpu, callOptions(readOptions))),
    evaluate: (ref, inputs, evaluateOptions) =>
      marked(evaluate(ref, inputs, evaluateOptions)),
    evaluateMany: (ref, rows, evaluateOptions) =>
      marked(evaluateMany(ref, rows, evaluateOptions)),
    stepMany: (ref, rows, stepOptions) =>
      marked(stepMany(ref, rows, stepOptions)),
    loadClosure: (ref, closureOptions) =>
      marked(loadClosure(ref, closureOptions ?? {})),
  };

  return {
    reader,
    network,
    request: (method, params, requestOptions) => {
      const call = callOptions(requestOptions);
      return marked(
        withEndpoint(call, ({ url }) => rpcRequest(url, method, params, call)),
      );
    },
  };
}

function eitherSignal(
  first: AbortSignal | undefined,
  second: AbortSignal | undefined,
): AbortSignal | undefined {
  if (first === undefined) return second;
  if (second === undefined) return first;
  return AbortSignal.any([first, second]);
}

function decodeEvaluations(
  ref: CircuitRef,
  batch: EvalBatch,
  nOut: number,
  network: ChainNetwork,
  attempts: readonly RpcAttempt[],
): ChainEvaluation[] {
  const expectedBytes = Math.ceil(nOut / 8);
  return batch.rows.map((row, index): ChainEvaluation => {
    const returnData = batch.returnData[index] ?? "0x";
    if (returnData === "0x") {
      throw new TapeoutChainError(
        "CIRCUIT_NOT_FOUND",
        `${ref.cpu} returned no data for eval; it is not a TapeOut processor`,
      );
    }
    const packedOutput = decodeResult("eval", () =>
      decodeFunctionResult({
        abi: circuitsAbi,
        functionName: "eval",
        data: returnData,
      }),
    );
    const outputBytes = (packedOutput.length - 2) / 2;
    if (outputBytes !== expectedBytes) {
      throw new TapeoutChainError(
        "UNKNOWN",
        `eval of ${refLabel(ref)} returned ${outputBytes} bytes, but ${nOut} outputs pack into ${expectedBytes} (TAP-02 §5)`,
      );
    }
    return {
      chainId: X_LAYER.chainId,
      network,
      cpu: ref.cpu,
      id: ref.id,
      inputs: row.inputs,
      packedInput: row.packedInput,
      packedOutput,
      outputs: unpackBits(packedOutput, nOut),
      blockNumber: batch.blockNumber,
      rpcUrl: batch.url,
      calldata: row.calldata,
      via: "multicall3",
      startedAt: batch.startedAt,
      completedAt: batch.completedAt,
      latencyMs: batch.latencyMs,
      attempts,
    };
  });
}

function endpointUrls(options: TapeoutReaderOptions): string[] {
  if (options.rpcUrl !== undefined && options.rpcUrls !== undefined) {
    throw new RangeError("Pass rpcUrl or rpcUrls, not both");
  }
  const urls =
    options.rpcUrl === undefined
      ? [...(options.rpcUrls ?? X_LAYER.rpcUrls)]
      : [options.rpcUrl];
  if (urls.length === 0) {
    throw new RangeError("rpcUrls must list at least one endpoint");
  }
  for (const url of urls) {
    if (!isHttpUrl(url)) {
      throw new RangeError(`RPC endpoint "${url}" is not an http or https URL`);
    }
    if (isLocalEndpoint(url) && options.allowLocalFork !== true) {
      throw new RangeError(
        `RPC endpoint ${url} is a loopback or private-network address. A local node such as an anvil fork answers as chain 196 too, so pass allowLocalFork to read from it; its results are then marked as a local fork's, never as X Layer's.`,
      );
    }
  }
  return urls;
}

function isHttpUrl(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const { protocol } = new URL(url);
  return protocol === "http:" || protocol === "https:";
}

function isLocalEndpoint(url: string): boolean {
  return isLocalHostname(new URL(url).hostname);
}

/**
 * The network a session reading through these http(s) endpoints marks everything with:
 * "local-fork" when any of them is a loopback or private-network address, such as an anvil fork of
 * X Layer, so a page can name the fork before its first read comes back. Throws TypeError for a
 * string that is not a URL.
 */
export function endpointsNetwork(rpcUrls: readonly string[]): ChainNetwork {
  return rpcUrls.some(isLocalEndpoint) ? "local-fork" : "x-layer";
}

/**
 * Whether a direct eval failed because it needs more gas than one eth_call may use. Processors
 * are beacon proxies, so an eval that runs out of gas comes back as a revert with no data: the
 * proxy passes on what its failed delegatecall returned, and every revert Circuits.eval and
 * NetlistVM.run raise themselves carries a reason or a panic code. CPU 0xb00E…2f54 #21 answered
 * that way on rpc.xlayer.tech, xlayer.drpc.org and xlayerrpc.okx.com (data "0x") on 2026-10-19.
 * Out of gas outside a proxy, rpc.xlayer.tech says so itself: -32003 "out of gas: gas required
 * exceeds: 50000000".
 */
function isOutOfGas(error: unknown): boolean {
  if (!(error instanceof TapeoutChainError)) return false;
  if (error.code === "RPC_ERROR") {
    return /out of gas|gas required exceeds/i.test(error.message);
  }
  // rpcRequest gives UNKNOWN only to a revert it could not classify.
  return (
    error.code === "UNKNOWN" &&
    error.revertReason === undefined &&
    (error.revertData === undefined || error.revertData === "0x")
  );
}

/** Runs a viem decode, turning its failure into a TapeoutChainError that names the result. */
export function decodeResult<T>(what: string, decode: () => T): T {
  try {
    return decode();
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new TapeoutChainError(
      "UNKNOWN",
      `could not decode the ${what} result: ${reason}`,
      { cause },
    );
  }
}

/** A JSON-RPC hex quantity as a bigint; anything else is an RPC_ERROR naming `method`. */
export function quantity(value: unknown, method: string): bigint {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]+$/.test(value)) {
    throw new TapeoutChainError(
      "RPC_ERROR",
      `${method} returned ${JSON.stringify(value)}, not a hex quantity`,
    );
  }
  return BigInt(value);
}

function assertTimeout(timeoutMs: number): void {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError(
      `timeoutMs must be a positive number of milliseconds, got ${timeoutMs}`,
    );
  }
}

function assertOutputCount(nOut: number): number {
  if (!Number.isInteger(nOut) || nOut < 1 || nOut > MAX_PINS) {
    throw new RangeError(
      `nOut must be an integer from 1 to ${MAX_PINS}, got ${nOut}`,
    );
  }
  return nOut;
}
