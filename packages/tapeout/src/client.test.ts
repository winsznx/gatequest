import {
  bytesToHex,
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionData,
  encodeFunctionResult,
  multicall3Abi,
} from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { circuitsAbi, factoryAbi, X_LAYER } from "./chain";
import { createTapeoutReader, endpointsNetwork } from "./client";
import { encodeNetlist } from "./codec";
import { explainChainError } from "./errors";
import { circuitStats } from "./evaluate";
import type { Address, Bit, CircuitRef, Element, Hex } from "./types";
import { checkNetlist } from "./well-formed";

const RPC_URL = "https://rpc.example.test";
const CPU0: Address = "0x839bdD6fa7A66416A609A735e11DE5411B98574e";
const OTHER_CPU: Address = "0xF044d395C91E77459E6b2155015e14F0DD9B349f";
const NOT_A_CONTRACT: Address = "0x00000000000000000000000000000000000000aa";
/** Answers circuitInfo and netlist like a processor, but the factory never registered it. */
const LOOKALIKE: Address = "0x00000000000000000000000000000000000000cc";
const XOR_1: CircuitRef = { cpu: CPU0, id: 1n };
const XOR_NETLIST: Hex =
  "0x00000002000003000000020000040000000300000400000005000006";
/** What eval(1, input) returned on X Layer CPU #0 on 2026-10-18; the stub replays it. */
const XOR_EVAL: Record<string, Hex> = {
  "0x00": "0x00",
  "0x01": "0x01",
  "0x02": "0x01",
  "0x03": "0x00",
};
const BLOCK = 73_514_353n;

interface FakeCircuit {
  info: readonly [number, number, number, number];
  netlist: Hex;
  owner: Address;
  evalTable?: Record<string, Hex>;
  /** step answers keyed "<packed state>|<packed inputs>": [newState, outputs]. */
  stepTable?: Record<string, readonly [Hex, Hex]>;
}

type CallOutcome = { result: Hex } | { revert: Hex; message: string };

interface RecordedRequest {
  method: string;
  params: unknown[];
}

const ERROR_STRING = "0x08c379a0";

function errorString(reason: string): Hex {
  return `${ERROR_STRING}${encodeAbiParameters([{ type: "string" }], [reason]).slice(2)}`;
}

function reverted(reason: string): CallOutcome {
  return {
    revert: errorString(reason),
    message: `execution reverted: ${reason}`,
  };
}

/** A JSON-RPC endpoint backed by in-memory processors, answering like rpc.xlayer.tech does. */
class FakeChain {
  chainId = 196;
  readonly requests: RecordedRequest[] = [];
  readonly circuits = new Map<string, FakeCircuit>();
  readonly registered = new Set<string>([
    CPU0.toLowerCase(),
    OTHER_CPU.toLowerCase(),
  ]);
  /** Contracts with processor code that isCPU does not list. */
  readonly lookalikes = new Set<string>();
  evalBytesOverride?: Hex;
  /**
   * Most evals one aggregate3 can run before the node's eth_call gas cap stops it. Past it a
   * subcall runs out of gas and aggregate3 reverts "Multicall3: call failed", as on X Layer.
   */
  evalsPerCallCap = Number.POSITIVE_INFINITY;

  constructor() {
    this.add(XOR_1, {
      info: [2, 1, 0, 4],
      netlist: XOR_NETLIST,
      owner: "0x571d447f4f24688eC35Ccf07f1D6993655F6aF15",
      evalTable: XOR_EVAL,
    });
  }

  add(ref: CircuitRef, circuit: FakeCircuit): void {
    this.circuits.set(`${ref.cpu.toLowerCase()}#${ref.id}`, circuit);
  }

  requestsFor(method: string): RecordedRequest[] {
    return this.requests.filter((request) => request.method === method);
  }

  readonly fetch = async (
    _input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const body: unknown = JSON.parse(String(init?.body));
    if (!isRequest(body))
      throw new Error("the stub got a request that is not JSON-RPC");
    this.requests.push({ method: body.method, params: body.params });
    const reply = (payload: Record<string, unknown>): Response =>
      new Response(
        JSON.stringify({ jsonrpc: "2.0", id: body.id, ...payload }),
        { status: 200 },
      );
    switch (body.method) {
      case "eth_chainId":
        return reply({ result: `0x${this.chainId.toString(16)}` });
      case "eth_blockNumber":
        return reply({ result: `0x${BLOCK.toString(16)}` });
      case "eth_call": {
        const [transaction] = body.params;
        if (!isCall(transaction))
          throw new Error("the stub got an eth_call without to/data");
        const outcome = this.call(transaction.to, transaction.data);
        return "revert" in outcome
          ? reply({
              error: {
                code: 3,
                message: outcome.message,
                data: outcome.revert,
              },
            })
          : reply({ result: outcome.result });
      }
      default:
        return reply({
          error: { code: -32601, message: "rpc method is not whitelisted" },
        });
    }
  };

  private call(to: Address, data: Hex): CallOutcome {
    const target = to.toLowerCase();
    if (target === X_LAYER.multicall3.toLowerCase())
      return this.aggregate(data);
    if (target === X_LAYER.factory.toLowerCase()) {
      const { functionName, args } = decodeFunctionData({
        abi: factoryAbi,
        data,
      });
      if (functionName !== "isCPU")
        throw new Error(`the stub factory has no ${functionName}`);
      const [cpu] = args;
      return {
        result: encodeFunctionResult({
          abi: factoryAbi,
          functionName: "isCPU",
          result: this.registered.has(cpu.toLowerCase()),
        }),
      };
    }
    if (!this.registered.has(target) && !this.lookalikes.has(target)) {
      return { result: "0x" };
    }
    const decoded = decodeFunctionData({ abi: circuitsAbi, data });
    if (decoded.functionName === "name") {
      return {
        result: encodeFunctionResult({
          abi: circuitsAbi,
          functionName: "name",
          result: target === CPU0.toLowerCase() ? "OnlyTestXLayer" : "Other",
        }),
      };
    }
    if (decoded.functionName === "TAPEOUT_FEE") {
      return {
        result: encodeFunctionResult({
          abi: circuitsAbi,
          functionName: "TAPEOUT_FEE",
          result: 1_300_000_000_000_000n,
        }),
      };
    }
    if (
      decoded.functionName !== "circuitInfo" &&
      decoded.functionName !== "netlist" &&
      decoded.functionName !== "eval" &&
      decoded.functionName !== "step" &&
      decoded.functionName !== "ownerOf"
    ) {
      throw new Error(`the stub processor has no ${decoded.functionName}`);
    }
    const [id] = decoded.args;
    const circuit = this.circuits.get(`${target}#${id}`);
    if (!circuit) {
      return decoded.functionName === "ownerOf"
        ? {
            revert: `0x7e273289${encodeAbiParameters([{ type: "uint256" }], [id]).slice(2)}`,
            message: "execution reverted",
          }
        : reverted("no circuit");
    }
    switch (decoded.functionName) {
      case "circuitInfo":
        return {
          result: encodeFunctionResult({
            abi: circuitsAbi,
            functionName: "circuitInfo",
            result: circuit.info,
          }),
        };
      case "netlist":
        return {
          result: encodeFunctionResult({
            abi: circuitsAbi,
            functionName: "netlist",
            result: circuit.netlist,
          }),
        };
      case "ownerOf":
        return {
          result: encodeFunctionResult({
            abi: circuitsAbi,
            functionName: "ownerOf",
            result: circuit.owner,
          }),
        };
      case "eval": {
        if (circuit.info[2] > 0) return reverted("has latch: use step");
        const [, packedInput] = decoded.args;
        const output =
          this.evalBytesOverride ?? circuit.evalTable?.[packedInput];
        if (!output)
          throw new Error(`the stub has no eval answer for ${packedInput}`);
        return {
          result: encodeFunctionResult({
            abi: circuitsAbi,
            functionName: "eval",
            result: output,
          }),
        };
      }
      case "step": {
        const [, packedState, packedInput] = decoded.args;
        const answer = circuit.stepTable?.[`${packedState}|${packedInput}`];
        if (!answer)
          throw new Error(
            `the stub has no step answer for ${packedState}|${packedInput}`,
          );
        return {
          result: encodeFunctionResult({
            abi: circuitsAbi,
            functionName: "step",
            result: answer,
          }),
        };
      }
    }
  }

  /** Multicall3.aggregate3: with allowFailure = false any failing call reverts the whole batch. */
  private aggregate(data: Hex): CallOutcome {
    const { functionName, args } = decodeFunctionData({
      abi: multicall3Abi,
      data,
    });
    if (functionName !== "aggregate3")
      throw new Error(`the stub multicall has no ${functionName}`);
    const [calls] = args;
    const evals = calls.filter(({ callData }) =>
      callData.startsWith("0x934d06ea"),
    );
    if (evals.length > this.evalsPerCallCap) {
      return reverted("Multicall3: call failed");
    }
    const results: { success: boolean; returnData: Hex }[] = [];
    for (const { target, allowFailure, callData } of calls) {
      if (
        target.toLowerCase() === X_LAYER.multicall3.toLowerCase() &&
        callData === "0x42cbb15c"
      ) {
        results.push({
          success: true,
          returnData: encodeAbiParameters([{ type: "uint256" }], [BLOCK]),
        });
        continue;
      }
      const outcome = this.call(target, callData);
      if ("revert" in outcome) {
        if (!allowFailure) return reverted("Multicall3: call failed");
        results.push({ success: false, returnData: outcome.revert });
      } else {
        results.push({ success: true, returnData: outcome.result });
      }
    }
    return {
      result: encodeFunctionResult({
        abi: multicall3Abi,
        functionName: "aggregate3",
        result: results,
      }),
    };
  }
}

function isRequest(
  value: unknown,
): value is { id: number; method: string; params: unknown[] } {
  return (
    typeof value === "object" &&
    value !== null &&
    "method" in value &&
    "params" in value &&
    "id" in value
  );
}

function isCall(value: unknown): value is { to: Address; data: Hex } {
  return (
    typeof value === "object" &&
    value !== null &&
    "to" in value &&
    "data" in value
  );
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected the promise to reject");
}

function decodeAggregate(request: RecordedRequest | undefined) {
  const [transaction] = request?.params ?? [];
  if (!isCall(transaction)) throw new Error("not an eth_call");
  const { functionName, args } = decodeFunctionData({
    abi: multicall3Abi,
    data: transaction.data,
  });
  if (functionName !== "aggregate3")
    throw new Error(`not an aggregate3 call: ${functionName}`);
  return { to: transaction.to, calls: args[0] };
}

function callsTo(target: Address): RecordedRequest[] {
  return chain
    .requestsFor("eth_call")
    .filter(
      (request) =>
        isCall(request.params[0]) &&
        request.params[0].to.toLowerCase() === target.toLowerCase(),
    );
}

/** Answers eth_calls made straight to CPU0 with `answer`; everything else goes to the stub chain. */
function stubDirectEvals(answer: (id: number) => Promise<Response>): void {
  vi.stubGlobal(
    "fetch",
    async (input: string | URL | Request, init?: RequestInit) => {
      const body: unknown = JSON.parse(String(init?.body));
      if (!isRequest(body))
        throw new Error("the stub got a request that is not JSON-RPC");
      const [transaction] = body.params;
      return isCall(transaction) &&
        transaction.to.toLowerCase() === CPU0.toLowerCase()
        ? answer(body.id)
        : chain.fetch(input, init);
    },
  );
}

function rpcError(id: number, error: Record<string, unknown>): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, error }));
}

const ALL_ROWS: Bit[][] = [
  [0, 0],
  [1, 0],
  [0, 1],
  [1, 1],
];

/** `count` rows cycling through ALL_ROWS, and the XOR each one should read back. */
function cyclingRows(count: number): { rows: Bit[][]; xor: number[][] } {
  const rows = Array.from(
    { length: count },
    (_, i): Bit[] => ALL_ROWS[i % ALL_ROWS.length] ?? [0, 0],
  );
  return { rows, xor: rows.map(([a = 0, b = 0]) => [a ^ b]) };
}

let chain: FakeChain;

beforeEach(() => {
  chain = new FakeChain();
  vi.stubGlobal("fetch", chain.fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Remembrance Seal #2 (CPU #183): newState = a OR (state AND b), output = state, read 2026-12-07. */
const SEAL: CircuitRef = {
  cpu: "0x0DBa1BcB8Abdc1BE2A0a2F9d9DDc745f32297239",
  id: 2n,
};
const SEAL_STEPS: Record<string, readonly [Hex, Hex]> = {
  "0x00|0x00": ["0x00", "0x00"],
  "0x00|0x01": ["0x01", "0x00"],
  "0x00|0x02": ["0x00", "0x00"],
  "0x00|0x03": ["0x01", "0x00"],
  "0x01|0x00": ["0x00", "0x01"],
  "0x01|0x01": ["0x01", "0x01"],
  "0x01|0x02": ["0x01", "0x01"],
  "0x01|0x03": ["0x01", "0x01"],
};
const SEAL_ROWS = Array.from({ length: 8 }, (_, index) => ({
  state: [(index >> 2) & 1] as Bit[],
  inputs: [index & 1, (index >> 1) & 1] as Bit[],
}));

describe("stepMany", () => {
  beforeEach(() => {
    chain.registered.add(SEAL.cpu.toLowerCase());
    chain.add(SEAL, {
      info: [2, 1, 1, 8],
      netlist:
        "0x010000090000000400000300000005000005000000020000020000000600000600000007000008000000040000040000000a00000a",
      owner: "0xa66f492F6f4A5a2B028F18355B63ce240940E0E5",
      stepTable: SEAL_STEPS,
    });
  });

  it("bundles every step with getBlockNumber in one aggregate3 call", async () => {
    // #given
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    await reader.stepMany(SEAL, SEAL_ROWS, { nState: 1, nOut: 1 });
    // #then
    const aggregates = chain
      .requestsFor("eth_call")
      .filter(
        (request) =>
          isCall(request.params[0]) &&
          request.params[0].to === X_LAYER.multicall3,
      );
    expect(aggregates).toHaveLength(1);
  });

  it("returns each row's new state and outputs with the state and inputs that were sent", async () => {
    // #given
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const steps = await reader.stepMany(SEAL, SEAL_ROWS, {
      nState: 1,
      nOut: 1,
    });
    // #then
    expect(
      steps.map(
        (step) =>
          `${step.state.join("")}${step.inputs.join("")}>${step.newState.join("")}/${step.outputs.join("")}@${step.blockNumber}`,
      ),
    ).toEqual([
      `000>0/0@${BLOCK}`,
      `010>1/0@${BLOCK}`,
      `001>0/0@${BLOCK}`,
      `011>1/0@${BLOCK}`,
      `100>0/1@${BLOCK}`,
      `110>1/1@${BLOCK}`,
      `101>1/1@${BLOCK}`,
      `111>1/1@${BLOCK}`,
    ]);
  });

  it("refuses a state width of zero before sending anything", async () => {
    // #given
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const read = reader.stepMany(SEAL, SEAL_ROWS, { nState: 0, nOut: 1 });
    // #then
    await expect(read).rejects.toThrow(RangeError);
  });
});

describe("evaluateMany", () => {
  it("sends one aggregate3 eth_call bundling getBlockNumber with one eval per row, allowFailure false", async () => {
    // #given
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    await reader.evaluateMany(XOR_1, ALL_ROWS);
    // #then
    const aggregates = chain
      .requestsFor("eth_call")
      .filter(
        (request) =>
          isCall(request.params[0]) &&
          request.params[0].to === X_LAYER.multicall3,
      );
    expect(aggregates).toHaveLength(1);
    expect(decodeAggregate(aggregates[0]).calls).toEqual([
      {
        target: X_LAYER.multicall3,
        allowFailure: false,
        callData: "0x42cbb15c",
      },
      ...(["0x00", "0x01", "0x02", "0x03"] satisfies Hex[]).map((packed) => ({
        target: CPU0,
        allowFailure: false,
        callData: encodeFunctionData({
          abi: circuitsAbi,
          functionName: "eval",
          args: [1n, packed],
        }),
      })),
    ]);
  });

  it("returns one ChainEvaluation per row with every field filled from the response", async () => {
    // #given
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    const before = Date.now();
    // #when
    const results = await reader.evaluateMany(XOR_1, ALL_ROWS);
    // #then
    expect(
      results.map(
        ({ startedAt, completedAt, latencyMs, attempts, ...rest }) => rest,
      ),
    ).toEqual(
      ALL_ROWS.map((inputs, index) => {
        const packedInput = bytesToHex(new Uint8Array([index]));
        return {
          chainId: 196,
          network: "x-layer",
          cpu: CPU0,
          id: 1n,
          inputs,
          packedInput,
          packedOutput: XOR_EVAL[packedInput],
          outputs: [index === 1 || index === 2 ? 1 : 0],
          blockNumber: BLOCK,
          rpcUrl: RPC_URL,
          calldata: encodeFunctionData({
            abi: circuitsAbi,
            functionName: "eval",
            args: [1n, packedInput],
          }),
          via: "multicall3",
        };
      }),
    );
    for (const { startedAt, completedAt, latencyMs } of results) {
      expect(startedAt).toBeGreaterThanOrEqual(before);
      expect(completedAt).toBeGreaterThanOrEqual(startedAt);
      expect(latencyMs).toBeGreaterThanOrEqual(0);
    }
  });

  it("runs every eval at the block the caller names", async () => {
    // #given
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    await reader.evaluateMany(XOR_1, ALL_ROWS, { nOut: 1, blockNumber: BLOCK });
    // #then
    expect(
      chain.requestsFor("eth_call").map((request) => request.params[1]),
    ).toEqual([`0x${BLOCK.toString(16)}`]);
  });

  it("checks eth_chainId once per reader and reads circuitInfo once per circuit", async () => {
    // #given
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    await reader.evaluate(XOR_1, [1, 0]);
    await reader.evaluate(XOR_1, [0, 1]);
    await reader.evaluateMany(XOR_1, ALL_ROWS);
    // #then
    expect({
      chainId: chain.requestsFor("eth_chainId").length,
      ethCalls: chain.requestsFor("eth_call").length,
    }).toEqual({ chainId: 1, ethCalls: 4 });
  });

  it("skips circuitInfo when the caller passes nOut", async () => {
    // #given
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const result = await reader.evaluate(XOR_1, [1, 1], { nOut: 1 });
    // #then
    expect({
      outputs: result.outputs,
      ethCalls: chain.requestsFor("eth_call").length,
    }).toEqual({ outputs: [0], ethCalls: 1 });
  });

  it("returns nothing and sends nothing for no rows", async () => {
    // #given
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const results = await reader.evaluateMany(XOR_1, []);
    // #then
    expect({ results, requests: chain.requests.length }).toEqual({
      results: [],
      requests: 0,
    });
  });

  it("refuses results from a chain other than X Layer", async () => {
    // #given an endpoint that serves BNB Smart Chain
    chain.chainId = 56;
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const error = await rejection(reader.evaluate(XOR_1, [1, 0]));
    // #then
    expect(explainChainError(error)).toMatchObject({
      code: "WRONG_CHAIN",
      retryable: false,
    });
  });

  it("recovers the processor's reason when aggregate3 hides it", async () => {
    // #given a stateful circuit, whose eval reverts "has latch: use step"
    const stateful: CircuitRef = { cpu: CPU0, id: 4n };
    chain.add(stateful, { info: [0, 1, 2, 10], netlist: "0x", owner: CPU0 });
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const error = await rejection(reader.evaluate(stateful, [], { nOut: 1 }));
    // #then the direct eval call explains the "Multicall3: call failed" revert
    expect(error).toMatchObject({
      code: "STATEFUL_EVAL",
      revertReason: "has latch: use step",
    });
    expect(chain.requestsFor("eth_call").at(-1)?.params[0]).toEqual({
      to: CPU0,
      data: encodeFunctionData({
        abi: circuitsAbi,
        functionName: "eval",
        args: [4n, "0x"],
      }),
    });
  });

  it("reports a missing circuit as CIRCUIT_NOT_FOUND", async () => {
    // #given
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const error = await rejection(
      reader.evaluate({ cpu: CPU0, id: 999_999n }, [0, 0]),
    );
    // #then
    expect(error).toMatchObject({
      code: "CIRCUIT_NOT_FOUND",
      revertReason: "no circuit",
    });
  });

  it("reports an address without a processor as CIRCUIT_NOT_FOUND", async () => {
    // #given an address with no code, where aggregate3's call succeeds with empty data
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const error = await rejection(
      reader.evaluate({ cpu: NOT_A_CONTRACT, id: 1n }, [0, 0], { nOut: 1 }),
    );
    // #then
    expect(error).toMatchObject({ code: "CIRCUIT_NOT_FOUND" });
  });

  it("splits more than 32 rows into aggregate3 calls of at most 32 evals, all read at the first call's block", async () => {
    // #given 70 rows
    const { rows, xor } = cyclingRows(70);
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const results = await reader.evaluateMany(XOR_1, rows, { nOut: 1 });
    // #then the second and third calls are pinned to the block the first one reported
    const pinned = `0x${BLOCK.toString(16)}`;
    expect({
      outputs: results.map((result) => result.outputs),
      blocks: [...new Set(results.map((result) => result.blockNumber))],
      calls: callsTo(X_LAYER.multicall3).map((request) => ({
        evals: decodeAggregate(request).calls.length - 1,
        block: request.params[1],
      })),
    }).toEqual({
      outputs: xor,
      blocks: [BLOCK],
      calls: [
        { evals: 32, block: "latest" },
        { evals: 32, block: pinned },
        { evals: 6, block: pinned },
      ],
    });
  });

  it("halves a batch the node's gas cap refuses, once the processor has answered a row directly", async () => {
    // #given a node whose eth_call gas cap fits 10 evals in one aggregate3
    chain.evalsPerCallCap = 10;
    const { rows, xor } = cyclingRows(32);
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const results = await reader.evaluateMany(XOR_1, rows, { nOut: 1 });
    // #then
    expect({
      outputs: results.map((result) => result.outputs),
      blocks: [...new Set(results.map((result) => result.blockNumber))],
    }).toEqual({ outputs: xor, blocks: [BLOCK] });
  });

  it("reports a row that fits in no aggregate3 call as EVAL_TOO_LARGE, which retrying cannot fix", async () => {
    // #given a node whose gas cap stops a single eval inside aggregate3, though eval alone succeeds
    chain.evalsPerCallCap = 0;
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const error = await rejection(reader.evaluate(XOR_1, [1, 0], { nOut: 1 }));
    // #then
    expect(explainChainError(error)).toMatchObject({
      code: "EVAL_TOO_LARGE",
      retryable: false,
    });
  });

  it.each([
    {
      reply: "a revert with no data (rpc.xlayer.tech, xlayer.drpc.org)",
      error: { code: 3, message: "execution reverted" },
    },
    {
      reply: "a revert with data 0x (xlayerrpc.okx.com)",
      error: { code: 3, message: "execution reverted", data: "0x" },
    },
    {
      reply: "the node's own out-of-gas error",
      error: {
        code: -32003,
        message: "out of gas: gas required exceeds: 50000000",
      },
    },
  ])("reports an eval that runs out of gas even on its own as EVAL_TOO_LARGE, given $reply", async ({
    error,
  }) => {
    // #given a single eval past the node's gas cap. Processors are beacon proxies, so on X Layer it
    // comes back as a revert with no data (CPU 0xb00E…2f54 #21, 2026-10-19); outside a proxy the
    // node reports the out-of-gas itself.
    chain.evalsPerCallCap = 0;
    stubDirectEvals(async (id) => rpcError(id, error));
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const failure = await rejection(
      reader.evaluate(XOR_1, [1, 0], { nOut: 1 }),
    );
    // #then
    expect(explainChainError(failure)).toMatchObject({
      code: "EVAL_TOO_LARGE",
      retryable: false,
    });
  });

  it.each([
    {
      failure: "could not be sent",
      answer: async (): Promise<Response> => {
        throw new TypeError("fetch failed");
      },
      code: "RPC_UNAVAILABLE",
    },
    {
      failure: "reverted with data the reader cannot name",
      answer: async (id: number): Promise<Response> =>
        rpcError(id, {
          code: 3,
          message: "execution reverted",
          data: "0xdeadbeef",
        }),
      code: "UNKNOWN",
    },
  ])("does not report a direct eval that $failure as EVAL_TOO_LARGE", async ({
    answer,
    code,
  }) => {
    // #given a refused aggregate3 call, and a direct eval that fails for another reason
    chain.evalsPerCallCap = 0;
    stubDirectEvals(answer);
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const failure = await rejection(
      reader.evaluate(XOR_1, [1, 0], { nOut: 1 }),
    );
    // #then
    expect(explainChainError(failure)).toMatchObject({
      code,
      retryable: true,
    });
  });

  it("rejects output bytes that do not match nOut instead of misreading them", async () => {
    // #given a node answering two bytes for a one-output circuit
    chain.evalBytesOverride = "0x0100";
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const error = await rejection(reader.evaluate(XOR_1, [1, 0]));
    // #then
    expect(error).toMatchObject({
      code: "UNKNOWN",
      message: expect.stringContaining("returned 2 bytes"),
    });
  });
});

describe("transport failures", () => {
  const hangingFetch = (
    _input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener(
        "abort",
        () => reject(init.signal?.reason),
        { once: true },
      );
    });

  it("times out with RPC_TIMEOUT and the PRD's copy", async () => {
    // #given an endpoint that never answers
    vi.stubGlobal("fetch", hangingFetch);
    const reader = createTapeoutReader({ rpcUrl: RPC_URL, timeoutMs: 20 });
    // #when
    const error = await rejection(reader.evaluate(XOR_1, [1, 0]));
    // #then
    expect(explainChainError(error)).toEqual({
      code: "RPC_TIMEOUT",
      message:
        "Local simulator is ready. X Layer comparison unavailable; retry.",
      retryable: true,
    });
  });

  it("stops with ABORTED when the caller's signal fires", async () => {
    // #given a read in flight
    vi.stubGlobal("fetch", hangingFetch);
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    const controller = new AbortController();
    const pending = rejection(
      reader.evaluate(XOR_1, [1, 0], { signal: controller.signal }),
    );
    // #when the inputs change and the caller cancels
    controller.abort();
    // #then
    expect(await pending).toMatchObject({ code: "ABORTED" });
  });

  it("does not send a request whose signal has already fired", async () => {
    // #given
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const error = await rejection(
      reader.evaluate(XOR_1, [1, 0], { signal: AbortSignal.abort() }),
    );
    // #then
    expect({ error, requests: chain.requests.length }).toMatchObject({
      error: { code: "ABORTED" },
      requests: 0,
    });
  });

  it("maps HTTP 504 to a retryable RPC_UNAVAILABLE", async () => {
    // #given CloudFront answering 504, as rpc.xlayer.tech did once on 2026-10-18
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response("<HTML><TITLE>504 Gateway Timeout ERROR</TITLE></HTML>", {
          status: 504,
        }),
    );
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const error = await rejection(reader.getBlockNumber());
    // #then
    expect(error).toMatchObject({
      code: "RPC_UNAVAILABLE",
      retryable: true,
      message: expect.stringContaining("HTTP 504"),
    });
  });

  it("retries a read that hit one transient HTTP 504", async () => {
    // #given CloudFront answering 504 once, then the node answering normally
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      async (input: string | URL | Request, init?: RequestInit) => {
        calls += 1;
        return calls === 1
          ? new Response(
              "<HTML><TITLE>504 Gateway Timeout ERROR</TITLE></HTML>",
              { status: 504 },
            )
          : chain.fetch(input, init);
      },
    );
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when / #then
    expect(await reader.getBlockNumber()).toBe(BLOCK);
  });

  it("retries the JSON-RPC rate-limit error -32016", async () => {
    // #given a node that rate-limits the first request
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      async (input: string | URL | Request, init?: RequestInit) => {
        calls += 1;
        return calls === 1
          ? new Response(
              JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                error: { code: -32016, message: "rate limit exceeded" },
              }),
            )
          : chain.fetch(input, init);
      },
    );
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when / #then
    expect(await reader.getBlockNumber()).toBe(BLOCK);
  });

  it("gives up on a 504 that persists after three attempts per request", async () => {
    // #given
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      calls += 1;
      return new Response("504 Gateway Timeout", { status: 504 });
    });
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when getBlockNumber sends eth_chainId and eth_blockNumber side by side
    const error = await rejection(reader.getBlockNumber());
    // #then
    expect({ error, calls }).toMatchObject({
      error: { code: "RPC_UNAVAILABLE", retryable: true },
      calls: 6,
    });
  });

  it("does not repeat a request the node refused for good", async () => {
    // #given
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      calls += 1;
      return new Response("bad request", { status: 400 });
    });
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const error = await rejection(reader.getBlockNumber());
    // #then one attempt each for eth_chainId and eth_blockNumber
    expect({ error, calls }).toMatchObject({
      error: { code: "RPC_ERROR" },
      calls: 2,
    });
  });

  it("maps a network failure to RPC_UNAVAILABLE", async () => {
    // #given fetch rejecting the way undici does when the host is unreachable
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed");
    });
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const error = await rejection(reader.getCircuitInfo(XOR_1));
    // #then
    expect(error).toMatchObject({ code: "RPC_UNAVAILABLE" });
  });

  it("maps a JSON-RPC error that is not a revert to RPC_ERROR", async () => {
    // #given a node that rejects the method
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            error: { code: -32005, message: "limit exceeded" },
          }),
        ),
    );
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const error = await rejection(reader.getBlockNumber());
    // #then
    expect(error).toMatchObject({ code: "RPC_ERROR", retryable: true });
  });

  it("stops retrying when the caller cancels during the pause before the next attempt", async () => {
    // #given an endpoint answering 504, and a caller that cancels once both first attempts are back
    const controller = new AbortController();
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      calls += 1;
      if (calls === 2) setTimeout(() => controller.abort(), 0);
      return new Response("504 Gateway Timeout", { status: 504 });
    });
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when eth_chainId and the aggregate3 call are both waiting to be sent again
    const error = await rejection(
      reader.evaluate(XOR_1, [1, 0], {
        nOut: 1,
        signal: controller.signal,
      }),
    );
    // #then
    expect({ error, calls }).toMatchObject({
      error: { code: "ABORTED" },
      calls: 2,
    });
  });

  it("rejects a non-positive timeout", () => {
    // #given / #when / #then
    expect(() =>
      createTapeoutReader({ rpcUrl: RPC_URL, timeoutMs: 0 }),
    ).toThrow(RangeError);
  });
});

describe("endpoint list", () => {
  const DOWN_URL = "https://down.example.test";
  const BUSY_URL = "https://busy.example.test";
  const BSC_URL = "https://bsc.example.test";

  /** Records the endpoint of every request and answers from `answer`. */
  function stubEndpoints(
    answer: (url: string, init?: RequestInit) => Promise<Response>,
  ): string[] {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        urls.push(url);
        return answer(url, init);
      },
    );
    return urls;
  }

  it("sends reads to the official X Layer RPC first by default", async () => {
    // #given
    const urls = stubEndpoints((url, init) => chain.fetch(url, init));
    // #when
    await createTapeoutReader().getBlockNumber();
    // #then
    expect([...new Set(urls)]).toEqual(["https://rpc.xlayer.tech"]);
  });

  it("moves to the next endpoint when one cannot be reached, and records which one answered", async () => {
    // #given an unreachable first endpoint
    stubEndpoints(async (url, init) => {
      if (url === DOWN_URL) throw new TypeError("fetch failed");
      return chain.fetch(url, init);
    });
    const reader = createTapeoutReader({ rpcUrls: [DOWN_URL, RPC_URL] });
    // #when
    const results = await reader.evaluateMany(XOR_1, ALL_ROWS, { nOut: 1 });
    // #then the endpoint that answered was checked to be X Layer before its results were used
    expect({
      outputs: results.map((result) => result.outputs),
      rpcUrls: [...new Set(results.map((result) => result.rpcUrl))],
      chainChecks: chain.requestsFor("eth_chainId").length,
    }).toEqual({
      outputs: [[0], [1], [1], [0]],
      rpcUrls: [RPC_URL],
      chainChecks: 1,
    });
  });

  it("moves to the next endpoint once the first stays overloaded through three attempts", async () => {
    // #given a first endpoint that rate-limits every request
    const urls = stubEndpoints(async (url, init) =>
      url === BUSY_URL
        ? new Response("Too Many Requests", { status: 429 })
        : chain.fetch(url, init),
    );
    const reader = createTapeoutReader({ rpcUrls: [BUSY_URL, RPC_URL] });
    // #when
    const block = await reader.getBlockNumber();
    // #then eth_chainId and eth_blockNumber were each tried three times there
    expect({
      block,
      busyCalls: urls.filter((url) => url === BUSY_URL).length,
    }).toEqual({ block: BLOCK, busyCalls: 6 });
  });

  it("moves to the next endpoint after a timeout, giving each attempt its own", async () => {
    // #given a first endpoint that never answers
    stubEndpoints((url, init) =>
      url === DOWN_URL
        ? new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              "abort",
              () => reject(init.signal?.reason),
              { once: true },
            );
          })
        : chain.fetch(url, init),
    );
    const reader = createTapeoutReader({
      rpcUrls: [DOWN_URL, RPC_URL],
      timeoutMs: 20,
    });
    // #when
    const result = await reader.evaluate(XOR_1, [0, 1], { nOut: 1 });
    // #then
    expect({ outputs: result.outputs, rpcUrl: result.rpcUrl }).toEqual({
      outputs: [1],
      rpcUrl: RPC_URL,
    });
  });

  it("checks the chain of a fallback endpoint too, after the first one passed and went down", async () => {
    // #given a first endpoint already checked to be X Layer, and a second one serving BNB Smart Chain
    const bsc = new FakeChain();
    bsc.chainId = 56;
    let firstIsDown = false;
    stubEndpoints(async (url, init) => {
      if (url === BSC_URL) return bsc.fetch(url, init);
      if (firstIsDown) throw new TypeError("fetch failed");
      return chain.fetch(url, init);
    });
    const reader = createTapeoutReader({ rpcUrls: [RPC_URL, BSC_URL] });
    await reader.getBlockNumber();
    // #when the first endpoint stops answering
    firstIsDown = true;
    const error = await rejection(reader.evaluate(XOR_1, [1, 0]));
    // #then
    expect(explainChainError(error)).toMatchObject({
      code: "WRONG_CHAIN",
      retryable: false,
    });
  });

  it("does not try another endpoint for a read the caller cancelled", async () => {
    // #given two endpoints, the first one slow to answer
    const controller = new AbortController();
    const urls = stubEndpoints(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(init.signal?.reason),
            { once: true },
          );
        }),
    );
    const reader = createTapeoutReader({ rpcUrls: [RPC_URL, DOWN_URL] });
    const pending = rejection(
      reader.evaluate(XOR_1, [1, 0], { signal: controller.signal }),
    );
    // #when
    controller.abort();
    // #then
    expect({ error: await pending, urls: [...new Set(urls)] }).toMatchObject({
      error: { code: "ABORTED" },
      urls: [RPC_URL],
    });
  });

  it("rejects an empty endpoint list", () => {
    // #given / #when / #then
    expect(() => createTapeoutReader({ rpcUrls: [] })).toThrow(RangeError);
  });

  it("rejects rpcUrl given next to rpcUrls", () => {
    // #given / #when / #then
    expect(() =>
      createTapeoutReader({ rpcUrl: RPC_URL, rpcUrls: [RPC_URL] }),
    ).toThrow(RangeError);
  });

  it("rejects an endpoint that is not an http or https URL", () => {
    // #given / #when / #then
    expect(() => createTapeoutReader({ rpcUrl: "rpc.xlayer.tech" })).toThrow(
      RangeError,
    );
  });
});

describe("local endpoints", () => {
  const FORK_URL = "http://127.0.0.1:8545";

  it.each([
    FORK_URL,
    "http://localhost:8545",
    "http://anvil.localhost:8545",
    "http://127.1:8545",
    "http://[::1]:8545",
    "http://[::ffff:127.0.0.1]:8545",
    "http://0.0.0.0:8545",
    "http://10.0.0.7:8545",
    "http://172.20.1.2:8545",
    "http://192.168.1.20:8545",
    "http://169.254.169.254/",
    "http://[fd12:3456::1]:8545",
    "http://[fe80::1]:8545",
  ])("refuses %s unless allowLocalFork is set, since a fork answers as chain 196 too", (url) => {
    // #given / #when / #then
    expect(() => createTapeoutReader({ rpcUrl: url })).toThrow(RangeError);
  });

  it.each([
    "https://rpc.xlayer.tech",
    "https://172.32.0.1",
    "https://192.169.0.1",
    "https://[2001:db8::1]",
  ])("accepts %s, which is not a local address", (url) => {
    // #given / #when / #then
    expect(() => createTapeoutReader({ rpcUrl: url })).not.toThrow();
  });

  it("reads from a local endpoint when allowLocalFork is set, and marks the result as a local fork's", async () => {
    // #given
    const reader = createTapeoutReader({
      rpcUrl: FORK_URL,
      allowLocalFork: true,
    });
    // #when
    const result = await reader.evaluate(XOR_1, [1, 0], { nOut: 1 });
    // #then
    expect({ outputs: result.outputs, network: result.network }).toEqual({
      outputs: [1],
      network: "local-fork",
    });
  });

  it("marks a result from a public endpoint as X Layer's", async () => {
    // #given
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const result = await reader.evaluate(XOR_1, [1, 0], { nOut: 1 });
    // #then
    expect(result.network).toBe("x-layer");
  });

  it("names the network endpoints read through before any read, the way a session marks results", () => {
    // #given
    const lists = [[RPC_URL], [RPC_URL, FORK_URL], [...X_LAYER.rpcUrls]];
    // #when
    const networks = lists.map(endpointsNetwork);
    // #then
    expect(networks).toEqual(["x-layer", "local-fork", "x-layer"]);
  });
});

describe("reads", () => {
  it("decodes circuitInfo", async () => {
    // #given / #when
    const info = await createTapeoutReader({ rpcUrl: RPC_URL }).getCircuitInfo(
      XOR_1,
    );
    // #then
    expect(info).toEqual({ nIn: 2, nOut: 1, nState: 0, gateCount: 4 });
  });

  it("decodes the netlist with the pin counts from circuitInfo", async () => {
    // #given / #when
    const netlist = await createTapeoutReader({ rpcUrl: RPC_URL }).getNetlist(
      XOR_1,
    );
    // #then
    expect({
      nIn: netlist.nIn,
      nOut: netlist.nOut,
      bytes: bytesToHex(encodeNetlist(netlist.elements)),
    }).toEqual({
      nIn: 2,
      nOut: 1,
      bytes: XOR_NETLIST,
    });
  });

  it("reads the owner, the CPU registration and the tape-out fee", async () => {
    // #given
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const [owner, registered, unregistered, fee] = await Promise.all([
      reader.getOwner(XOR_1),
      reader.isRegisteredCpu(CPU0),
      reader.isRegisteredCpu(NOT_A_CONTRACT),
      reader.getTapeoutFee(CPU0),
    ]);
    // #then
    expect({ owner, registered, unregistered, fee }).toEqual({
      owner: "0x571d447f4f24688eC35Ccf07f1D6993655F6aF15",
      registered: true,
      unregistered: false,
      fee: 1_300_000_000_000_000n,
    });
  });

  it("maps ownerOf's ERC721NonexistentToken to CIRCUIT_NOT_FOUND", async () => {
    // #given / #when
    const error = await rejection(
      createTapeoutReader({ rpcUrl: RPC_URL }).getOwner({
        cpu: CPU0,
        id: 404n,
      }),
    );
    // #then
    expect(error).toMatchObject({
      code: "CIRCUIT_NOT_FOUND",
      revertReason: "ERC721NonexistentToken",
    });
  });

  it("reads the block number", async () => {
    // #given / #when / #then
    expect(
      await createTapeoutReader({ rpcUrl: RPC_URL }).getBlockNumber(),
    ).toBe(BLOCK);
  });
});

describe("loadClosure", () => {
  function refTo(cpu: Address, id: bigint, ins: number[]): Element {
    return { op: "REF", cpu, id, nIns: ins.length, nOuts: 1, ins };
  }

  beforeEach(() => {
    // parent (CPU0 #10) = XOR(XOR #1(a, b), c), where the inner XOR is OTHER_CPU #102, which REFs XOR #1
    chain.add(
      { cpu: OTHER_CPU, id: 102n },
      {
        info: [2, 1, 0, 4],
        netlist: bytesToHex(encodeNetlist([refTo(CPU0, 1n, [2, 3])])),
        owner: OTHER_CPU,
      },
    );
    chain.add(
      { cpu: CPU0, id: 10n },
      {
        info: [3, 1, 0, 8],
        netlist: bytesToHex(
          encodeNetlist([
            refTo(OTHER_CPU, 102n, [2, 3]),
            refTo(CPU0, 1n, [5, 4]),
          ]),
        ),
        owner: CPU0,
      },
    );
  });

  it("loads every circuit reachable through REF, once each, across processors", async () => {
    // #given
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const closure = await reader.loadClosure({ cpu: CPU0, id: 10n });
    // #then
    expect({
      refs: closure.refs,
      stats: circuitStats(closure.root, closure.resolve),
      issues: checkNetlist(closure.root, closure.resolve),
      netlistReads: chain
        .requestsFor("eth_call")
        .filter(
          (request) =>
            isCall(request.params[0]) &&
            request.params[0].data.startsWith("0x3fc4be56"),
        ).length,
    }).toEqual({
      refs: [
        { cpu: OTHER_CPU, id: 102n },
        { cpu: CPU0, id: 1n },
      ],
      stats: { nState: 0, gateCount: 8 },
      issues: [],
      netlistReads: 3,
    });
  });

  it("stops at maxCircuits with CLOSURE_TOO_LARGE", async () => {
    // #given
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const error = await rejection(
      reader.loadClosure({ cpu: CPU0, id: 10n }, { maxCircuits: 2 }),
    );
    // #then
    expect(error).toMatchObject({ code: "CLOSURE_TOO_LARGE" });
  });

  it("says CLOSURE_TOO_LARGE counted the root along with what it REFs", async () => {
    // #given #10, which reaches 2 circuits through REF: 3 with itself
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const error = await rejection(
      reader.loadClosure({ cpu: CPU0, id: 10n }, { maxCircuits: 2 }),
    );
    // #then
    expect(error).toMatchObject({
      message: "0x839b…574e #10 needs more than 2 circuits, itself included",
    });
  });

  it("loads a closure of exactly maxCircuits circuits, the root included", async () => {
    // #given
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const closure = await reader.loadClosure(
      { cpu: CPU0, id: 10n },
      { maxCircuits: 3 },
    );
    // #then
    expect(closure.refs).toHaveLength(2);
  });

  it("refuses a root on a processor the factory has not registered", async () => {
    // #given a look-alike contract serving the XOR netlist as its circuit #1
    chain.lookalikes.add(LOOKALIKE.toLowerCase());
    chain.add(
      { cpu: LOOKALIKE, id: 1n },
      { info: [2, 1, 0, 4], netlist: XOR_NETLIST, owner: LOOKALIKE },
    );
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const error = await rejection(
      reader.loadClosure({ cpu: LOOKALIKE, id: 1n }),
    );
    // #then
    expect(error).toMatchObject({ code: "REF_NOT_CPU", retryable: false });
  });

  it("leaves out a REF child on an unregistered look-alike, so checkNetlist reports it unresolved", async () => {
    // #given CPU0 #20, one REF to the look-alike's circuit #2, which serves the XOR netlist
    chain.lookalikes.add(LOOKALIKE.toLowerCase());
    chain.add(
      { cpu: LOOKALIKE, id: 2n },
      { info: [2, 1, 0, 4], netlist: XOR_NETLIST, owner: LOOKALIKE },
    );
    chain.add(
      { cpu: CPU0, id: 20n },
      {
        info: [2, 1, 0, 4],
        netlist: bytesToHex(encodeNetlist([refTo(LOOKALIKE, 2n, [2, 3])])),
        owner: CPU0,
      },
    );
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const closure = await reader.loadClosure({ cpu: CPU0, id: 20n });
    // #then tapeout would revert "REF: target not a registered CPU" for this REF
    expect({
      refs: closure.refs,
      child: closure.resolve({ cpu: LOOKALIKE, id: 2n }),
      issues: checkNetlist(closure.root, closure.resolve).map(
        ({ code, element }) => ({ code, element }),
      ),
      lookalikeReads: callsTo(LOOKALIKE).length,
    }).toEqual({
      refs: [],
      child: undefined,
      issues: [{ code: "REF: unresolved", element: 0 }],
      lookalikeReads: 0,
    });
  });

  it("asks the factory about each processor once per reader", async () => {
    // #given
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when the #10 closure, on CPU0 and OTHER_CPU, is loaded twice
    await reader.loadClosure({ cpu: CPU0, id: 10n });
    await reader.loadClosure({ cpu: CPU0, id: 10n });
    // #then
    const asked = callsTo(X_LAYER.factory).map((request) => {
      const [transaction] = request.params;
      if (!isCall(transaction)) throw new Error("not an eth_call");
      const { functionName, args } = decodeFunctionData({
        abi: factoryAbi,
        data: transaction.data,
      });
      if (functionName !== "isCPU")
        throw new Error(`not an isCPU call: ${functionName}`);
      return args[0].toLowerCase();
    });
    expect(asked).toEqual([CPU0.toLowerCase(), OTHER_CPU.toLowerCase()]);
  });
});

describe("reads that take a signal", () => {
  it.each([
    [
      "getCircuitInfo",
      (signal: AbortSignal) =>
        createTapeoutReader({ rpcUrl: RPC_URL }).getCircuitInfo(XOR_1, {
          signal,
        }),
    ],
    [
      "getNetlist",
      (signal: AbortSignal) =>
        createTapeoutReader({ rpcUrl: RPC_URL }).getNetlist(XOR_1, { signal }),
    ],
    [
      "getOwner",
      (signal: AbortSignal) =>
        createTapeoutReader({ rpcUrl: RPC_URL }).getOwner(XOR_1, { signal }),
    ],
    [
      "isRegisteredCpu",
      (signal: AbortSignal) =>
        createTapeoutReader({ rpcUrl: RPC_URL }).isRegisteredCpu(CPU0, {
          signal,
        }),
    ],
    [
      "getProcessorName",
      (signal: AbortSignal) =>
        createTapeoutReader({ rpcUrl: RPC_URL }).getProcessorName(CPU0, {
          signal,
        }),
    ],
  ] as const)("%s sends nothing once its signal has fired", async (_name, read) => {
    // #given / #when
    const error = await rejection(read(AbortSignal.abort()));
    // #then
    expect({ error, requests: chain.requests.length }).toMatchObject({
      error: { code: "ABORTED" },
      requests: 0,
    });
  });

  it("stops a read in flight when its signal fires", async () => {
    // #given an endpoint that never answers, and a read waiting on it
    vi.stubGlobal(
      "fetch",
      (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(init.signal?.reason),
            { once: true },
          );
        }),
    );
    const controller = new AbortController();
    const pending = rejection(
      createTapeoutReader({ rpcUrl: RPC_URL }).getCircuitInfo(XOR_1, {
        signal: controller.signal,
      }),
    );
    // #when
    controller.abort();
    // #then
    expect(await pending).toMatchObject({ code: "ABORTED" });
  });

  it("gives each read its own timeout", async () => {
    // #given an endpoint that never answers
    vi.stubGlobal(
      "fetch",
      (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(init.signal?.reason),
            { once: true },
          );
        }),
    );
    // #when
    const error = await rejection(
      createTapeoutReader({ rpcUrl: RPC_URL }).getOwner(XOR_1, {
        timeoutMs: 20,
      }),
    );
    // #then
    expect(error).toMatchObject({ code: "RPC_TIMEOUT" });
  });
});

describe("the eth_chainId check", () => {
  it("is sent once for reads that start together on a fresh reader", async () => {
    // #given
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    await Promise.all([
      reader.isRegisteredCpu(CPU0),
      reader.getCircuitInfo(XOR_1),
      reader.getOwner(XOR_1),
      reader.evaluate(XOR_1, [1, 0], { nOut: 1 }),
    ]);
    // #then
    expect(chain.requestsFor("eth_chainId")).toHaveLength(1);
  });

  it("keeps going for the reads still waiting when one of them is cancelled", async () => {
    // #given an eth_chainId answer held back until both reads wait for it
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal(
      "fetch",
      async (input: string | URL | Request, init?: RequestInit) => {
        const body: unknown = JSON.parse(String(init?.body));
        if (isRequest(body) && body.method === "eth_chainId") await held;
        return chain.fetch(input, init);
      },
    );
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    const controller = new AbortController();
    const cancelled = rejection(
      reader.getCircuitInfo(XOR_1, { signal: controller.signal }),
    );
    const kept = reader.getOwner(XOR_1);
    // #when
    controller.abort();
    release();
    // #then
    expect({
      cancelled: await cancelled,
      kept: await kept,
      chainChecks: chain.requestsFor("eth_chainId").length,
    }).toMatchObject({
      cancelled: { code: "ABORTED" },
      kept: "0x571d447f4f24688eC35Ccf07f1D6993655F6aF15",
      chainChecks: 1,
    });
  });

  it("is sent again by the next read after a check that got no answer", async () => {
    // #given an endpoint that cannot be reached for the first eth_chainId
    let chainIdCalls = 0;
    vi.stubGlobal(
      "fetch",
      async (input: string | URL | Request, init?: RequestInit) => {
        const body: unknown = JSON.parse(String(init?.body));
        if (isRequest(body) && body.method === "eth_chainId") {
          chainIdCalls += 1;
          if (chainIdCalls === 1) throw new TypeError("fetch failed");
        }
        return chain.fetch(input, init);
      },
    );
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    const first = await rejection(reader.getBlockNumber());
    // #when
    const block = await reader.getBlockNumber();
    // #then
    expect({ first, block, chainIdCalls }).toMatchObject({
      first: { code: "RPC_UNAVAILABLE" },
      block: BLOCK,
      chainIdCalls: 2,
    });
  });
});

describe("getProcessorName", () => {
  it("reads name() once per processor", async () => {
    // #given
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const names = [
      await reader.getProcessorName(CPU0),
      await reader.getProcessorName(CPU0),
    ];
    // #then
    expect({ names, reads: callsTo(CPU0).length }).toEqual({
      names: ["OnlyTestXLayer", "OnlyTestXLayer"],
      reads: 1,
    });
  });

  it("reports an address without a processor as CIRCUIT_NOT_FOUND", async () => {
    // #given / #when
    const error = await rejection(
      createTapeoutReader({ rpcUrl: RPC_URL }).getProcessorName(NOT_A_CONTRACT),
    );
    // #then
    expect(error).toMatchObject({ code: "CIRCUIT_NOT_FOUND" });
  });
});

describe("attempts on a ChainEvaluation", () => {
  const DOWN_URL = "https://down.example.test";

  it("lists the one attempt that answered", async () => {
    // #given
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const result = await reader.evaluate(XOR_1, [1, 0], { nOut: 1 });
    // #then
    expect(result.attempts).toEqual([
      { url: RPC_URL, outcome: "answered", ms: expect.any(Number) },
    ]);
  });

  it("lists an endpoint that could not be reached before the one that answered", async () => {
    // #given
    vi.stubGlobal(
      "fetch",
      async (input: string | URL | Request, init?: RequestInit) => {
        if (String(input) === DOWN_URL) throw new TypeError("fetch failed");
        return chain.fetch(input, init);
      },
    );
    const reader = createTapeoutReader({ rpcUrls: [DOWN_URL, RPC_URL] });
    // #when
    const result = await reader.evaluate(XOR_1, [1, 0], { nOut: 1 });
    // #then
    expect(
      result.attempts?.map(({ url, outcome }) => ({ url, outcome })),
    ).toEqual([
      { url: DOWN_URL, outcome: "unavailable" },
      { url: RPC_URL, outcome: "answered" },
    ]);
  });

  it("times each attempt on its own, a timed-out one included", async () => {
    // #given a first endpoint that never answers
    vi.stubGlobal(
      "fetch",
      (input: string | URL | Request, init?: RequestInit) =>
        String(input) === DOWN_URL
          ? new Promise<Response>((_resolve, reject) => {
              init?.signal?.addEventListener(
                "abort",
                () => reject(init.signal?.reason),
                { once: true },
              );
            })
          : chain.fetch(input, init),
    );
    const reader = createTapeoutReader({
      rpcUrls: [DOWN_URL, RPC_URL],
      timeoutMs: 50,
    });
    // #when
    const result = await reader.evaluate(XOR_1, [0, 1], { nOut: 1 });
    // #then
    const [timedOut, answered] = result.attempts ?? [];
    expect({
      outcomes: result.attempts?.map(({ outcome }) => outcome),
      waitedForTimeout: (timedOut?.ms ?? 0) >= 40,
      answeredAfter: answered !== undefined && answered.ms >= 0,
    }).toEqual({
      outcomes: ["timeout", "answered"],
      waitedForTimeout: true,
      answeredAfter: true,
    });
  });

  it("lists an overloaded attempt that was asked again", async () => {
    // #given an endpoint answering 503 to the first aggregate3 call
    let aggregates = 0;
    vi.stubGlobal(
      "fetch",
      async (input: string | URL | Request, init?: RequestInit) => {
        const body: unknown = JSON.parse(String(init?.body));
        if (isRequest(body) && body.method === "eth_call") {
          aggregates += 1;
          if (aggregates === 1) {
            return new Response("503 Service Unavailable", { status: 503 });
          }
        }
        return chain.fetch(input, init);
      },
    );
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const result = await reader.evaluate(XOR_1, [1, 1], { nOut: 1 });
    // #then
    expect(result.attempts?.map(({ outcome }) => outcome)).toEqual([
      "overloaded",
      "answered",
    ]);
  });

  it("shares one list among the rows of one read, one attempt per aggregate3 call", async () => {
    // #given 70 rows, which take three aggregate3 calls
    const { rows } = cyclingRows(70);
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const results = await reader.evaluateMany(XOR_1, rows, { nOut: 1 });
    // #then
    expect({
      lists: new Set(results.map((result) => result.attempts)).size,
      outcomes: results[0]?.attempts?.map(({ outcome }) => outcome),
    }).toEqual({ lists: 1, outcomes: ["answered", "answered", "answered"] });
  });

  it("leaves the circuitInfo read out of the list", async () => {
    // #given a reader that has to read circuitInfo for the output count
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const result = await reader.evaluate(XOR_1, [1, 0]);
    // #then
    expect({
      ethCalls: chain.requestsFor("eth_call").length,
      attempts: result.attempts?.length,
    }).toEqual({ ethCalls: 2, attempts: 1 });
  });
});

describe("failures on a local fork", () => {
  const FORK_URL = "http://127.0.0.1:8545";

  it("are marked as the fork's, so their copy names the fork instead of X Layer", async () => {
    // #given
    const reader = createTapeoutReader({
      rpcUrl: FORK_URL,
      allowLocalFork: true,
    });
    // #when
    const error = await rejection(
      reader.getCircuitInfo({ cpu: CPU0, id: 404n }),
    );
    // #then
    expect({
      network:
        error instanceof Error && "network" in error
          ? error.network
          : undefined,
      explanation: explainChainError(error),
    }).toEqual({
      network: "local-fork",
      explanation: {
        code: "CIRCUIT_NOT_FOUND",
        message:
          "That circuit is not available on the local fork. Check the processor address and circuit id.",
        retryable: false,
      },
    });
  });

  it("are marked as X Layer's when they come from X Layer", async () => {
    // #given
    const reader = createTapeoutReader({ rpcUrl: RPC_URL });
    // #when
    const error = await rejection(
      reader.getCircuitInfo({ cpu: CPU0, id: 404n }),
    );
    // #then
    expect(error).toMatchObject({
      code: "CIRCUIT_NOT_FOUND",
      network: "x-layer",
    });
  });
});

describe.skipIf(process.env.LIVE_RPC !== "1")(
  "live X Layer (LIVE_RPC=1)",
  () => {
    beforeEach(() => {
      vi.unstubAllGlobals();
    });

    it("evaluates CPU #0 circuit #1 on all four rows in one block and gets XOR", async () => {
      // #given the public X Layer RPC
      const rpcUrl = X_LAYER.rpcUrls[0];
      const reader = createTapeoutReader({ rpcUrl });
      // #when
      const results = await reader.evaluateMany(XOR_1, ALL_ROWS);
      // #then
      const [first] = results;
      console.info(
        `[live] eval x4 via multicall3 at block ${first?.blockNumber}: ${first?.latencyMs.toFixed(1)} ms (${rpcUrl})`,
      );
      expect(results.map((result) => result.outputs)).toEqual([
        [0],
        [1],
        [1],
        [0],
      ]);
      expect(new Set(results.map((result) => result.blockNumber)).size).toBe(1);
    }, 30_000);

    it("reads through the default endpoint list and records the endpoint that answered", async () => {
      // #given the public X Layer RPCs, official first
      const reader = createTapeoutReader();
      const known: readonly string[] = X_LAYER.rpcUrls;
      // #when
      const results = await reader.evaluateMany(XOR_1, ALL_ROWS);
      // #then
      const [first] = results;
      console.info(
        `[live] default list: eval x4 at block ${first?.blockNumber}: ${first?.latencyMs.toFixed(1)} ms via ${first?.rpcUrl}`,
      );
      const answeredBy = [...new Set(results.map((result) => result.rpcUrl))];
      expect({
        outputs: results.map((result) => result.outputs),
        answeredBy: answeredBy.filter((url) => known.includes(url)),
      }).toEqual({ outputs: [[0], [1], [1], [0]], answeredBy });
    }, 60_000);
  },
);
