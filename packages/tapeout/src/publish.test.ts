import {
  bytesToHex,
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionData,
  encodeFunctionResult,
  getAddress,
  hexToBytes,
  keccak256,
  multicall3Abi,
  numberToHex,
  pad,
  parseAbi,
  toHex,
  zeroAddress,
} from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { circuitsAbi, factoryAbi, transistorsAbi, X_LAYER } from "./chain";
import { decodeNetlist, encodeNetlist } from "./codec";
import implementationFixture from "./fixtures/circuits-implementation-code.json";
import processorFixture from "./fixtures/processor-proxy-code.json";
import {
  beaconAbi,
  EIP1967_IMPLEMENTATION_SLOT,
  PINNED_IMPLEMENTATIONS,
  PINNED_PROCESSOR_CODE_HASH,
  TAPEOUT_BEACONS,
} from "./pins";
import {
  type ConfirmCheck,
  type ConfirmCheckId,
  confirmTapeout,
  QUOTE_MAX_AGE_MS,
  quoteTapeout,
  type TapeoutConfirmation,
  type TapeoutQuote,
  tapeoutTransaction,
} from "./publish";
import { isHexData } from "./rpc";
import type { Address, Bit, CircuitRef, Element, Hex, Netlist } from "./types";

const RPC_URL = "https://rpc.example.test";
const RPC_URLS = [RPC_URL];
/** An anvil fork's address, as publish.fork.test.ts uses one. The stub answers it like any other. */
const FORK_URLS = ["http://127.0.0.1:8545"];
const CPU0: Address = "0x839bdD6fa7A66416A609A735e11DE5411B98574e";
const CPU0_TRANSISTORS: Address = "0xbe0eeE424C49d44592e4D498740F5B031Ef8e26D";
/** CPU #254, whose circuit #1 is an AND by another author. */
const AND_CPU: Address = "0x6F74553bAe997e896AD76BaC27401602A01790E8";
/** Answers like a processor, but the factory never registered it. */
const LOOKALIKE: Address = "0x00000000000000000000000000000000000000cc";
/** The OP Stack GasPriceOracle predeploy. */
const GAS_PRICE_ORACLE: Address = "0x420000000000000000000000000000000000000F";
const WALLET = syntheticAddress("wallet");
const STRANGER = syntheticAddress("stranger");
/** An account with no code, which a mistaken hash may have sent to. */
const SOMEONE = syntheticAddress("someone");
const BLOCK = 73_650_198n;
/** nextId() on CPU #0 before the tape-out: the last id assigned. */
const LAST_ID = 103n;
const NEW_ID = LAST_ID + 1n;
const MINED_BLOCK = BLOCK + 2n;
const FEE = 1_300_000_000_000_000n;
const GAS_PRICE = 20_000_001n;
/** eth_estimateGas of this parent on rpc.xlayer.tech with a balance override, 2026-10-18. */
const ESTIMATE = 234_704n;
/** ESTIMATE plus 20%, rounded up. */
const GAS_LIMIT = 281_645n;
/** gasUsed of this parent's tape-out on the fork (check a-3). */
const GAS_USED = 228_737n;
const XOR_NETLIST: Hex =
  "0x00000002000003000000020000040000000300000400000005000006";
/** What eval(1, input) returned on X Layer CPU #0 on 2026-10-18. */
const XOR_EVAL: Record<string, Hex> = {
  "0x00": "0x00",
  "0x01": "0x01",
  "0x02": "0x01",
  "0x03": "0x00",
};
const XOR_TABLE: Bit[][] = [[0], [1], [1], [0]];
/**
 * Calldata of tapeout(REF(CPU #0, #1, [2, 3], 1), 2, 1), as live-reads.mjs built it for the
 * fork rehearsal on 2026-10-18 (plannedRefOnlyTapeout in write-path-live-reads.json).
 */
const FORK_VERIFIED_CALLDATA: Hex =
  "0x7bd3ac1d000000000000000000000000000000000000000000000000000000000000006000000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000002502839bdd6fa7a66416a609a735e11de5411b98574e00000000000000010201000002000003000000000000000000000000000000000000000000000000000000";
const DRY_RUN_BALANCE = FEE + 10n ** 18n;
const CIRCUITS_CODE = hex(implementationFixture.code);
const PROCESSOR_CODE = hex(processorFixture.code);
/** Runtime code that is neither TapeOut's processor proxy nor its circuits implementation. */
const OTHER_CODE: Hex = "0x6080604052";
const gasPriceOracleAbi = parseAbi([
  "function getOperatorFee(uint256 gasUsed) view returns (uint256)",
]);

function syntheticAddress(label: string): Address {
  return getAddress(
    `0x${keccak256(toHex(`gatequest/publish.test/${label}`)).slice(-40)}`,
  );
}

function refTo(cpu: Address, id: bigint, ins: number[], nOuts = 1): Element {
  return { op: "REF", cpu, id, nIns: ins.length, nOuts, ins };
}

const XOR_PARENT: Netlist = {
  nIn: 2,
  nOut: 1,
  elements: [refTo(CPU0, 1n, [2, 3])],
};
const AND_GATES: Netlist = {
  nIn: 2,
  nOut: 1,
  elements: [
    { op: "NAND", a: 2, b: 3 },
    { op: "NAND", a: 4, b: 4 },
  ],
};
/** A one-bit memory: its LATCH samples its own output. */
const TOGGLE_LATCH: Netlist = {
  nIn: 0,
  nOut: 1,
  elements: [{ op: "LATCH", d: 2 }],
};
/** One NAND with nine inputs, more than confirmTapeout compares row by row. */
const WIDE_NAND: Netlist = {
  nIn: 9,
  nOut: 1,
  elements: [{ op: "NAND", a: 2, b: 10 }],
};

interface FakeCircuit {
  info: readonly [number, number, number, number];
  netlist: Hex;
  evalTable?: Record<string, Hex>;
}

interface RpcError {
  code: number;
  message: string;
  data?: Hex;
}

type Outcome = { result: unknown } | { error: RpcError };

interface RecordedRequest {
  method: string;
  params: unknown[];
}

interface CallObject {
  from?: Address;
  to: Address;
  data: Hex;
  value?: Hex;
}

interface RpcLog {
  address: Address;
  topics: Hex[];
  data: Hex;
}

function hex(value: string): Hex {
  if (!isHexData(value))
    throw new Error(`fixture value is not hex: ${value.slice(0, 20)}`);
  return value;
}

function errorString(reason: string): Hex {
  return `0x08c379a0${encodeAbiParameters([{ type: "string" }], [reason]).slice(2)}`;
}

function reverted(reason: string): RpcError {
  return {
    code: 3,
    message: `execution reverted: ${reason}`,
    data: errorString(reason),
  };
}

/** ERC1155InsufficientBalance(sender, balance, needed, tokenId), as the transistor burn reverts. */
function insufficientBalance(
  sender: Address,
  balance: bigint,
  needed: bigint,
  tokenId: bigint,
): RpcError {
  return {
    code: 3,
    message: "execution reverted",
    data: `0x03dee4c5${encodeAbiParameters(
      [
        { type: "address" },
        { type: "uint256" },
        { type: "uint256" },
        { type: "uint256" },
      ],
      [sender, balance, needed, tokenId],
    ).slice(2)}`,
  };
}

function lower(address: string): string {
  return address.toLowerCase();
}

/**
 * A JSON-RPC endpoint backed by an in-memory X Layer: the factory, both beacons, CPU #0 and CPU
 * #254 with their circuits, CPU #0's transistors, the GasPriceOracle, and the receipts and
 * transactions a test mines. Errors look like rpc.xlayer.tech's.
 */
class FakeXLayer {
  chainId = 196;
  readonly requests: RecordedRequest[] = [];
  readonly registered = new Set([lower(CPU0), lower(AND_CPU)]);
  readonly lookalikes = new Set([lower(LOOKALIKE)]);
  readonly circuits = new Map<string, FakeCircuit>();
  /** NAND (0) and LATCH (1) held on CPU #0, by `${account}:${tokenId}`. */
  readonly transistors = new Map<string, bigint>();
  readonly receipts = new Map<string, unknown>();
  readonly transactions = new Map<string, unknown>();
  /** Runtime code by address; a registered processor without an entry has TapeOut's proxy code. */
  readonly codes = new Map<string, Hex>();
  factoryImplementation: Address = PINNED_IMPLEMENTATIONS.factoryImplementation;
  circuitsImplementation: Address =
    PINNED_IMPLEMENTATIONS.circuitsImplementation;
  transistorsImplementation: Address =
    PINNED_IMPLEMENTATIONS.transistorsImplementation;
  circuitsCode: Hex = CIRCUITS_CODE;
  /** Every processor answers with no data, as a proxy whose implementation has no code does. */
  processorsSilent = false;
  /** The newest block this node has; it refuses reads pinned to a later one, as op-geth does. */
  headBlock = MINED_BLOCK;
  /** What GasPriceOracle.getOperatorFee returns. */
  operatorFee = 0n;
  /** Forces every simulated tapeout (dry run or replay) to fail this way. */
  tapeoutError?: RpcError;
  estimateError?: RpcError;
  /** Receipt polls answered with null before the receipt shows up. */
  pendingPolls = 0;

  constructor() {
    this.add(
      { cpu: CPU0, id: 1n },
      { info: [2, 1, 0, 4], netlist: XOR_NETLIST, evalTable: XOR_EVAL },
    );
    this.add(
      { cpu: AND_CPU, id: 1n },
      { info: [2, 1, 0, 2], netlist: "0x0000000200000300000004000004" },
    );
  }

  add(ref: CircuitRef, circuit: FakeCircuit): void {
    this.circuits.set(`${lower(ref.cpu)}#${ref.id}`, circuit);
  }

  hold(account: Address, tokenId: bigint, amount: bigint): void {
    this.transistors.set(`${lower(account)}:${tokenId}`, amount);
  }

  requestsFor(method: string): RecordedRequest[] {
    return this.requests.filter((request) => request.method === method);
  }

  /** eth_calls sent straight to `address`. */
  callsTo(address: Address): RecordedRequest[] {
    return this.requestsFor("eth_call").filter(
      (request) =>
        isCall(request.params[0]) &&
        lower(request.params[0].to) === lower(address),
    );
  }

  readonly fetch = async (
    _input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const body: unknown = JSON.parse(String(init?.body));
    if (!isRequest(body))
      throw new Error("the stub got a request that is not JSON-RPC");
    this.requests.push({ method: body.method, params: body.params });
    const outcome = this.answer(body.method, body.params);
    return new Response(
      JSON.stringify({ jsonrpc: "2.0", id: body.id, ...outcome }),
    );
  };

  private answer(method: string, params: unknown[]): Outcome {
    switch (method) {
      case "eth_chainId":
        return { result: numberToHex(this.chainId) };
      case "eth_blockNumber":
        return { result: numberToHex(BLOCK) };
      case "eth_gasPrice":
        return { result: numberToHex(GAS_PRICE) };
      case "eth_getStorageAt": {
        const [address, slot, block] = params;
        const isFactorySlot =
          typeof address === "string" &&
          lower(address) === lower(X_LAYER.factory) &&
          slot === EIP1967_IMPLEMENTATION_SLOT;
        return (
          this.unserved(block) ?? {
            result: pad(isFactorySlot ? this.factoryImplementation : "0x00"),
          }
        );
      }
      case "eth_getCode": {
        const [address, block] = params;
        return (
          this.unserved(block) ?? {
            result: typeof address === "string" ? this.codeAt(address) : "0x",
          }
        );
      }
      case "eth_call": {
        const [call, block, overrides] = params;
        if (!isCall(call))
          throw new Error("the stub got an eth_call without to/data");
        return this.unserved(block) ?? this.call(call, overrides);
      }
      case "eth_estimateGas": {
        const [call, , overrides] = params;
        if (!isCall(call))
          throw new Error("the stub got an eth_estimateGas without to/data");
        if (this.estimateError) return { error: this.estimateError };
        const outcome = this.call(call, overrides);
        return "error" in outcome ? outcome : { result: numberToHex(ESTIMATE) };
      }
      case "eth_getTransactionReceipt": {
        if (this.pendingPolls > 0) {
          this.pendingPolls -= 1;
          return { result: null };
        }
        const [hash] = params;
        return { result: this.receipts.get(String(hash)) ?? null };
      }
      case "eth_getTransactionByHash": {
        const [hash] = params;
        return { result: this.transactions.get(String(hash)) ?? null };
      }
      default:
        return {
          error: { code: -32601, message: "rpc method is not whitelisted" },
        };
    }
  }

  /** op-geth's answer to a read pinned to a block it does not have yet. */
  private unserved(block: unknown): Outcome | undefined {
    return typeof block === "string" &&
      block.startsWith("0x") &&
      BigInt(block) > this.headBlock
      ? { error: { code: -32000, message: "header not found" } }
      : undefined;
  }

  private codeAt(address: string): Hex {
    const key = lower(address);
    if (key === lower(this.circuitsImplementation)) return this.circuitsCode;
    return (
      this.codes.get(key) ?? (this.registered.has(key) ? PROCESSOR_CODE : "0x")
    );
  }

  private call(call: CallObject, overrides?: unknown): Outcome {
    const target = lower(call.to);
    if (target === lower(X_LAYER.multicall3)) return this.aggregate(call.data);
    if (target === lower(X_LAYER.factory)) {
      const { functionName, args } = decodeFunctionData({
        abi: factoryAbi,
        data: call.data,
      });
      if (functionName !== "isCPU")
        throw new Error(`the stub factory has no ${functionName}`);
      return {
        result: encodeFunctionResult({
          abi: factoryAbi,
          functionName: "isCPU",
          result: this.registered.has(lower(args[0])),
        }),
      };
    }
    if (
      target === lower(TAPEOUT_BEACONS.circuits) ||
      target === lower(TAPEOUT_BEACONS.transistors)
    ) {
      return {
        result: encodeFunctionResult({
          abi: beaconAbi,
          functionName: "implementation",
          result:
            target === lower(TAPEOUT_BEACONS.circuits)
              ? this.circuitsImplementation
              : this.transistorsImplementation,
        }),
      };
    }
    if (target === lower(GAS_PRICE_ORACLE)) {
      decodeFunctionData({ abi: gasPriceOracleAbi, data: call.data });
      return {
        result: encodeFunctionResult({
          abi: gasPriceOracleAbi,
          functionName: "getOperatorFee",
          result: this.operatorFee,
        }),
      };
    }
    if (target === lower(CPU0_TRANSISTORS)) {
      const { functionName, args } = decodeFunctionData({
        abi: transistorsAbi,
        data: call.data,
      });
      if (functionName !== "balanceOf")
        throw new Error(`the stub transistors contract has no ${functionName}`);
      const [account, tokenId] = args;
      return {
        result: encodeFunctionResult({
          abi: transistorsAbi,
          functionName: "balanceOf",
          result: this.balance(account, tokenId),
        }),
      };
    }
    if (this.registered.has(target) || this.lookalikes.has(target)) {
      return this.processorsSilent
        ? { result: "0x" }
        : this.processor(call, overrides);
    }
    return { result: "0x" };
  }

  private processor(call: CallObject, overrides: unknown): Outcome {
    const decoded = decodeFunctionData({ abi: circuitsAbi, data: call.data });
    const cpu = lower(call.to);
    switch (decoded.functionName) {
      case "name":
        return {
          result: encodeFunctionResult({
            abi: circuitsAbi,
            functionName: "name",
            result: cpu === lower(CPU0) ? "OnlyTestXLayer" : "Policy Processor",
          }),
        };
      case "TAPEOUT_FEE":
        return {
          result: encodeFunctionResult({
            abi: circuitsAbi,
            functionName: "TAPEOUT_FEE",
            result: FEE,
          }),
        };
      case "transistors":
        return {
          result: encodeFunctionResult({
            abi: circuitsAbi,
            functionName: "transistors",
            result: CPU0_TRANSISTORS,
          }),
        };
      case "tapeout":
        return this.tapeout(call, decoded.args, overrides);
      case "circuitInfo":
      case "netlist":
      case "eval": {
        const [id] = decoded.args;
        const circuit = this.circuits.get(`${cpu}#${id}`);
        if (!circuit) return { error: reverted("no circuit") };
        if (decoded.functionName === "circuitInfo") {
          return {
            result: encodeFunctionResult({
              abi: circuitsAbi,
              functionName: "circuitInfo",
              result: circuit.info,
            }),
          };
        }
        if (decoded.functionName === "netlist") {
          return {
            result: encodeFunctionResult({
              abi: circuitsAbi,
              functionName: "netlist",
              result: circuit.netlist,
            }),
          };
        }
        if (circuit.info[2] > 0)
          return { error: reverted("has latch: use step") };
        const output = circuit.evalTable?.[decoded.args[1]];
        if (!output)
          throw new Error(`the stub has no eval answer for ${decoded.args[1]}`);
        return {
          result: encodeFunctionResult({
            abi: circuitsAbi,
            functionName: "eval",
            result: output,
          }),
        };
      }
      default:
        throw new Error(`the stub processor has no ${decoded.functionName}`);
    }
  }

  /** tapeout as eth_call simulates it: funds, then the fee, then the transistor burns. */
  private tapeout(
    call: CallObject,
    [nl, nIn]: readonly [Hex, number, number],
    overrides: unknown,
  ): Outcome {
    const sender = call.from ?? zeroAddress;
    const value = BigInt(call.value ?? "0x0");
    const balance = overrideBalance(overrides, sender);
    if (balance < value) {
      return {
        error: {
          code: -32000,
          message: `insufficient funds for gas * price + value: have ${balance} want ${value}`,
        },
      };
    }
    if (value !== FEE) return { error: reverted("tapeout fee") };
    if (this.tapeoutError) return { error: this.tapeoutError };
    const elements = decodeNetlist(hexToBytes(nl), nIn);
    for (const [op, tokenId] of [
      ["NAND", 0n],
      ["LATCH", 1n],
    ] as const) {
      const needed = BigInt(
        elements.filter((element) => element.op === op).length,
      );
      const held = this.balance(sender, tokenId);
      if (needed > held) {
        return { error: insufficientBalance(sender, held, needed, tokenId) };
      }
    }
    return {
      result: encodeFunctionResult({
        abi: circuitsAbi,
        functionName: "tapeout",
        result: NEW_ID,
      }),
    };
  }

  private balance(account: string, tokenId: bigint): bigint {
    return this.transistors.get(`${lower(account)}:${tokenId}`) ?? 0n;
  }

  /** Multicall3.aggregate3: with allowFailure = false any failing call reverts the whole batch. */
  private aggregate(data: Hex): Outcome {
    const { functionName, args } = decodeFunctionData({
      abi: multicall3Abi,
      data,
    });
    if (functionName !== "aggregate3")
      throw new Error(`the stub multicall has no ${functionName}`);
    const results: { success: boolean; returnData: Hex }[] = [];
    for (const { target, callData } of args[0]) {
      if (lower(target) === lower(X_LAYER.multicall3)) {
        results.push({
          success: true,
          returnData: encodeAbiParameters([{ type: "uint256" }], [MINED_BLOCK]),
        });
        continue;
      }
      const outcome = this.call({ to: target, data: callData });
      if ("error" in outcome)
        return { error: reverted("Multicall3: call failed") };
      results.push({ success: true, returnData: hex(String(outcome.result)) });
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

function overrideBalance(overrides: unknown, account: string): bigint {
  if (typeof overrides !== "object" || overrides === null) return 0n;
  for (const [address, state] of Object.entries(overrides)) {
    if (
      lower(address) === lower(account) &&
      typeof state === "object" &&
      state !== null &&
      "balance" in state &&
      typeof state.balance === "string"
    ) {
      return BigInt(state.balance);
    }
  }
  return 0n;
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

function isCall(value: unknown): value is CallObject {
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

/** A request that only ends when its signal aborts, as a hung RPC connection does. */
function hang(signal: AbortSignal | null | undefined): Promise<Response> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason), {
      once: true,
    });
  });
}

/** Sends `method` to `answer` and every other request to the stub chain. */
function stubMethod(
  method: string,
  answer: (init?: RequestInit) => Promise<Response>,
): void {
  vi.stubGlobal(
    "fetch",
    async (input: string | URL | Request, init?: RequestInit) => {
      const body: unknown = JSON.parse(String(init?.body));
      return isRequest(body) && body.method === method
        ? answer(init)
        : chain.fetch(input, init);
    },
  );
}

function tapedOutLog(
  address: Address,
  circuitId: bigint,
  author: Address,
  gateCount = 4,
  nState = 0,
): RpcLog {
  return {
    address,
    topics: topics(
      encodeEventTopics({
        abi: circuitsAbi,
        eventName: "TapedOut",
        args: { circuitId, author },
      }),
    ),
    data: encodeAbiParameters(
      [{ type: "uint32" }, { type: "uint32" }],
      [gateCount, nState],
    ),
  };
}

function mintLog(address: Address, to: Address, tokenId: bigint): RpcLog {
  return {
    address,
    topics: topics(
      encodeEventTopics({
        abi: circuitsAbi,
        eventName: "Transfer",
        args: { from: zeroAddress, to, tokenId },
      }),
    ),
    data: "0x",
  };
}

function topics(encoded: readonly unknown[]): Hex[] {
  return encoded.map((topic) => hex(String(topic)));
}

interface Mined {
  status?: "0x1" | "0x0";
  logs?: RpcLog[];
  from?: Address;
  gas?: bigint;
  gasUsed?: bigint;
  l1Fee?: Hex;
  /** operatorFeeScalar and operatorFeeConstant, which an OP Stack node adds to a receipt when either is not zero. */
  operatorFee?: { scalar: bigint; constant: bigint };
  /** Fields of the sent transaction that differ from tapeoutTransaction(quote). */
  sent?: { to?: Address; input?: Hex; value?: bigint };
  /** What the processor stores as the new circuit; nothing is stored when null. */
  stored?: FakeCircuit | null;
  /** How tapeout reverts on the chain the transaction landed on, which a replay sees. */
  revertWith?: RpcError;
}

/** Puts the outcome of sending tapeoutTransaction(quote) on the fake chain and returns its hash. */
function mine(quote: TapeoutQuote, mined: Mined = {}): Hex {
  const transaction = tapeoutTransaction(quote);
  const hash = keccak256(
    toHex(`gatequest/publish.test/${chain.receipts.size}`),
  );
  const sender = mined.from ?? quote.from;
  const to = mined.sent?.to ?? transaction.to;
  chain.tapeoutError = mined.revertWith;
  if (mined.stored !== null) {
    chain.add(
      { cpu: quote.cpu, id: NEW_ID },
      mined.stored ?? {
        info: [2, 1, 0, 4],
        netlist: quote.bytes,
        evalTable: XOR_EVAL,
      },
    );
  }
  chain.receipts.set(hash, {
    transactionHash: hash,
    status: mined.status ?? "0x1",
    blockNumber: numberToHex(MINED_BLOCK),
    gasUsed: numberToHex(mined.gasUsed ?? GAS_USED),
    effectiveGasPrice: numberToHex(GAS_PRICE),
    from: sender,
    to,
    l1Fee: mined.l1Fee ?? "0x0",
    ...(mined.operatorFee === undefined
      ? {}
      : {
          operatorFeeScalar: numberToHex(mined.operatorFee.scalar),
          operatorFeeConstant: numberToHex(mined.operatorFee.constant),
        }),
    logs: mined.logs ?? [
      mintLog(quote.cpu, sender, NEW_ID),
      tapedOutLog(quote.cpu, NEW_ID, sender),
    ],
  });
  chain.transactions.set(hash, {
    hash,
    from: sender,
    to,
    input: mined.sent?.input ?? transaction.data,
    value: numberToHex(mined.sent?.value ?? transaction.value),
    gas: numberToHex(mined.gas ?? transaction.gas),
    blockNumber: numberToHex(MINED_BLOCK),
  });
  return hash;
}

function quote(netlist: Netlist = XOR_PARENT): Promise<TapeoutQuote> {
  return quoteTapeout({ cpu: CPU0, netlist, from: WALLET, rpcUrls: RPC_URLS });
}

function failedChecks(confirmation: TapeoutConfirmation): ConfirmCheckId[] {
  return "checks" in confirmation
    ? confirmation.checks
        .filter((check) => check.outcome === "fail")
        .map((check) => check.id)
    : [];
}

function checkOf(
  confirmation: TapeoutConfirmation,
  id: ConfirmCheckId,
): ConfirmCheck | undefined {
  return "checks" in confirmation
    ? confirmation.checks.find((check) => check.id === id)
    : undefined;
}

/** How the publish copy names a transaction. */
/** A block as the check copy prints it: 73,650,200. */
function grouped(block: bigint): string {
  return block.toLocaleString("en-US");
}

function shortHash(hash: Hex): string {
  return `${hash.slice(0, 10)}…${hash.slice(-6)}`;
}

function tapeoutCalls(): RecordedRequest[] {
  return chain.callsTo(CPU0).filter(
    (request) =>
      isCall(request.params[0]) &&
      request.params[0].data.startsWith(
        encodeFunctionData({
          abi: circuitsAbi,
          functionName: "tapeout",
          args: ["0x", 0, 0],
        }).slice(0, 10),
      ),
  );
}

let chain: FakeXLayer;

beforeEach(() => {
  chain = new FakeXLayer();
  vi.stubGlobal("fetch", chain.fetch);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("quoteTapeout for a REF-only parent of XOR #1 on CPU #0", () => {
  it("is ready to sign, with nothing blocking it", async () => {
    // #given / #when
    const result = await quote();
    // #then
    expect({ ready: result.ready, blockers: result.blockers }).toEqual({
      ready: true,
      blockers: [],
    });
  });

  it("reads chain 196, the block, the processor and its live TAPEOUT_FEE", async () => {
    // #given / #when
    const result = await quote();
    // #then
    expect(result).toMatchObject({
      chainId: 196,
      network: "x-layer",
      blockNumber: BLOCK,
      cpu: CPU0,
      cpuName: "OnlyTestXLayer",
      registered: true,
      from: WALLET,
      fee: FEE,
    });
  });

  it("records when it was issued, so a stale quote can be refused", async () => {
    // #given
    const before = Date.now();
    // #when
    const result = await quote();
    // #then
    expect(result.issuedAt >= before && result.issuedAt <= Date.now()).toBe(
      true,
    );
  });

  it("encodes the netlist as tapeout will receive it and counts its elements", async () => {
    // #given / #when
    const result = await quote();
    // #then
    expect({
      bytes: result.bytes,
      nIn: result.nIn,
      nOut: result.nOut,
      counts: result.counts,
      issues: result.issues,
    }).toEqual({
      bytes:
        "0x02839bdd6fa7a66416a609a735e11de5411b98574e00000000000000010201000002000003",
      nIn: 2,
      nOut: 1,
      counts: { nand: 0, latch: 0, ref: 1 },
      issues: [],
    });
  });

  it("reports the REF child as registered, with its circuitInfo and matching pins", async () => {
    // #given / #when
    const result = await quote();
    // #then
    expect(result.children).toEqual([
      {
        ref: { cpu: CPU0, id: 1n },
        registered: true,
        info: { nIn: 2, nOut: 1, nState: 0, gateCount: 4 },
        pinsMatch: true,
        error: null,
      },
    ]);
  });

  it("expects circuitInfo flattened through the REF, as tapeout will store it", async () => {
    // #given / #when
    const result = await quote();
    // #then
    expect(result.expectedInfo).toEqual({
      nIn: 2,
      nOut: 1,
      nState: 0,
      gateCount: 4,
    });
  });

  it("needs no transistors, and reads how many the wallet holds", async () => {
    // #given / #when
    const result = await quote();
    // #then
    expect(result.transistors).toEqual({
      needed: { nand: 0n, latch: 0n },
      held: { nand: 0n, latch: 0n },
    });
  });

  it("predicts the circuit id the tape-out will mint from a dry run", async () => {
    // #given / #when
    const result = await quote();
    // #then
    expect({
      predictedCircuitId: result.predictedCircuitId,
      dryRunError: result.dryRunError,
    }).toEqual({ predictedCircuitId: NEW_ID, dryRunError: null });
  });

  it("dry-runs the exact tapeout from the wallet, carrying TAPEOUT_FEE, with a balance override", async () => {
    // #given / #when
    await quote();
    // #then
    expect(tapeoutCalls().map((request) => request.params)).toEqual([
      [
        {
          from: WALLET,
          to: CPU0,
          data: FORK_VERIFIED_CALLDATA,
          value: numberToHex(FEE),
        },
        "latest",
        { [WALLET]: { balance: numberToHex(DRY_RUN_BALANCE) } },
      ],
    ]);
  });

  it("estimates gas for the same call with the same override", async () => {
    // #given / #when
    await quote();
    // #then
    expect(
      chain.requestsFor("eth_estimateGas").map((request) => request.params),
    ).toEqual([
      [
        {
          from: WALLET,
          to: CPU0,
          data: FORK_VERIFIED_CALLDATA,
          value: numberToHex(FEE),
        },
        "latest",
        { [WALLET]: { balance: numberToHex(DRY_RUN_BALANCE) } },
      ],
    ]);
  });

  it("adds 20% to the gas estimate, rounding up", async () => {
    // #given / #when
    const result = await quote();
    // #then
    expect(result.gasLimit).toBe(GAS_LIMIT);
  });

  it("estimates the cost as TAPEOUT_FEE plus the gas limit at the quoted gas price", async () => {
    // #given / #when
    const result = await quote();
    // #then
    expect({
      gasPrice: result.gasPrice,
      maxCostWei: result.maxCostWei,
    }).toEqual({
      gasPrice: GAS_PRICE,
      maxCostWei: FEE + GAS_LIMIT * GAS_PRICE,
    });
  });

  it("finds every implementation equal to its pin", async () => {
    // #given / #when
    const result = await quote();
    // #then
    expect(result.implementation).toEqual({
      ok: true,
      expected: PINNED_IMPLEMENTATIONS,
      actual: PINNED_IMPLEMENTATIONS,
    });
  });

  it("reads the code hash of the implementation the circuits beacon names, and of the processor", async () => {
    // #given / #when
    await quote();
    // #then
    expect(
      chain
        .requestsFor("eth_getCode")
        .map((request) => request.params)
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    ).toEqual([
      [CPU0, "latest"],
      [PINNED_IMPLEMENTATIONS.circuitsImplementation, "latest"],
    ]);
  });

  it("finds TapeOut's processor proxy code at the processor", async () => {
    // #given / #when
    const result = await quote();
    // #then
    expect(result.processorCodeHash).toBe(PINNED_PROCESSOR_CODE_HASH);
  });

  it("freezes the quote it returns, nested values included", async () => {
    // #given / #when
    const result = await quote();
    // #then
    expect({
      quote: Object.isFrozen(result),
      element: Object.isFrozen(result.netlist.elements[0]),
      child: Object.isFrozen(result.children[0]),
      blockers: Object.isFrozen(result.blockers),
    }).toEqual({ quote: true, element: true, child: true, blockers: true });
  });

  it("leaves the caller's netlist as it was", async () => {
    // #given
    const netlist = structuredClone(XOR_PARENT);
    // #when
    await quote(netlist);
    // #then
    expect(Object.isFrozen(netlist.elements[0])).toBe(false);
  });
});

describe("quoteTapeout blockers", () => {
  it("blocks a processor the factory has not registered, and reads nothing from it", async () => {
    // #given / #when
    const result = await quoteTapeout({
      cpu: LOOKALIKE,
      netlist: XOR_PARENT,
      from: WALLET,
      rpcUrls: RPC_URLS,
    });
    // #then
    expect({
      ready: result.ready,
      blockers: result.blockers,
      readsFromIt: chain.callsTo(LOOKALIKE).length,
      fee: result.fee,
      dryRun: result.predictedCircuitId,
    }).toEqual({
      ready: false,
      blockers: [
        "0x0000…00cc is not a TapeOut processor on X Layer (the TapeOut factory has not registered it), so it can't take a tape-out.",
      ],
      readsFromIt: 0,
      fee: null,
      dryRun: null,
    });
  });

  it("blocks a registered processor whose code is not TapeOut's processor proxy, and reads nothing else from it", async () => {
    // #given CPU #0 listed in isCPU but running other code, and a REF child on CPU #254
    chain.codes.set(lower(CPU0), OTHER_CODE);
    // #when
    const result = await quote({
      nIn: 2,
      nOut: 1,
      elements: [refTo(AND_CPU, 1n, [2, 3])],
    });
    // #then
    expect({
      blockers: result.blockers,
      readsFromIt: chain.callsTo(CPU0).length,
    }).toEqual({
      blockers: [
        `0x839b…574e is registered with the TapeOut factory, but its code is not the processor proxy GateQuest reviewed (code hash ${keccak256(OTHER_CODE)}, not ${PINNED_PROCESSOR_CODE_HASH}), so GateQuest won't send a tape-out to it.`,
      ],
      readsFromIt: 0,
    });
  });

  it("blocks a REF to an unregistered processor once, without repeating the netlist issue it causes", async () => {
    // #given a REF to a look-alike's circuit, which tapeout refuses
    chain.add(
      { cpu: LOOKALIKE, id: 1n },
      { info: [2, 1, 0, 4], netlist: XOR_NETLIST },
    );
    chain.tapeoutError = reverted("REF: target not a registered CPU");
    // #when
    const result = await quote({
      nIn: 2,
      nOut: 1,
      elements: [refTo(LOOKALIKE, 1n, [2, 3])],
    });
    // #then
    expect(result.blockers).toEqual([
      "The REF to 0x0000…00cc #1 points at a contract the TapeOut factory has not registered as a processor, so tapeout would refuse it.",
    ]);
  });

  it("reads nothing from the unregistered processor a REF points at", async () => {
    // #given
    chain.add(
      { cpu: LOOKALIKE, id: 1n },
      { info: [2, 1, 0, 4], netlist: XOR_NETLIST },
    );
    // #when
    const result = await quote({
      nIn: 2,
      nOut: 1,
      elements: [refTo(LOOKALIKE, 1n, [2, 3])],
    });
    // #then
    expect({
      child: result.children[0],
      readsFromIt: chain.callsTo(LOOKALIKE).length,
    }).toEqual({
      child: {
        ref: { cpu: LOOKALIKE, id: 1n },
        registered: false,
        info: null,
        pinsMatch: false,
        error: null,
      },
      readsFromIt: 0,
    });
  });

  it("blocks a REF to a circuit its processor does not have", async () => {
    // #given
    chain.tapeoutError = reverted("no circuit");
    // #when
    const result = await quote({
      nIn: 2,
      nOut: 1,
      elements: [refTo(CPU0, 999n, [2, 3])],
    });
    // #then
    expect(result.blockers).toEqual([
      "0x839b…574e #999 could not be checked: That circuit is not available on X Layer. Check the processor address and circuit id.",
    ]);
  });

  it("blocks a REF whose pin counts differ from its target's", async () => {
    // #given a REF that feeds XOR #1 one input
    chain.tapeoutError = reverted("REF: pin mismatch");
    // #when
    const result = await quote({
      nIn: 1,
      nOut: 1,
      elements: [refTo(CPU0, 1n, [2])],
    });
    // #then
    expect(result.blockers).toEqual([
      "0x839b…574e #1 has 2 inputs and 1 output, but the REF to it declares 1 input and 1 output.",
    ]);
  });

  it("blocks a child that pulls in more circuits than one closure loads", async () => {
    // #given a chain of 70 circuits, each one REFing the next, ending in XOR #1
    for (let id = 2000n; id < 2070n; id += 1n) {
      const next = id === 2069n ? 1n : id + 1n;
      chain.add(
        { cpu: CPU0, id },
        {
          info: [2, 1, 0, 4],
          netlist: bytesToHex(encodeNetlist([refTo(CPU0, next, [2, 3])])),
        },
      );
    }
    // #when
    const result = await quote({
      nIn: 2,
      nOut: 1,
      elements: [refTo(CPU0, 2000n, [2, 3])],
    });
    // #then
    expect(result.blockers).toEqual([
      "0x839b…574e #2000 could not be checked: This circuit pulls in too many other circuits through REF to load here.",
    ]);
  });

  it("blocks a netlist tapeout would reject, in the processor's words", async () => {
    // #given a NAND that reads a signal no element has produced yet, from a wallet holding a NAND
    chain.hold(WALLET, 0n, 1n);
    chain.tapeoutError = reverted("NAND: future signal");
    // #when
    const result = await quote({
      nIn: 2,
      nOut: 1,
      elements: [{ op: "NAND", a: 2, b: 9 }],
    });
    // #then
    expect(result.blockers).toEqual([
      "TapeOut would reject this netlist: Element 0 (NAND) reads signal 9, but only signals 0 to 3 exist before it.",
    ]);
  });

  it("blocks NAND gates the wallet holds too few NAND transistors for, without repeating the dry run's revert", async () => {
    // #given an AND built from two NANDs, and a wallet holding one NAND
    chain.hold(WALLET, 0n, 1n);
    // #when
    const result = await quote(AND_GATES);
    // #then
    expect({
      blockers: result.blockers,
      dryRun: result.dryRunError?.code,
    }).toEqual({
      blockers: [
        "Taping out this netlist burns 2 NAND transistors from your wallet on processor 0x839b…574e, but the wallet holds 1. Mint 1 more there first, or build those gates from published circuits through REF, which burn none.",
      ],
      dryRun: "INSUFFICIENT_TRANSISTORS",
    });
  });

  it("blocks a LATCH the wallet holds no LATCH transistor for", async () => {
    // #given / #when
    const result = await quote(TOGGLE_LATCH);
    // #then
    expect(result.blockers).toEqual([
      "Taping out this netlist burns 1 LATCH transistor from your wallet on processor 0x839b…574e, but the wallet holds 0. Mint 1 more there first, or build those gates from published circuits through REF, which burn none.",
    ]);
  });

  it("is ready for NAND gates the wallet holds enough transistors for", async () => {
    // #given
    chain.hold(WALLET, 0n, 2n);
    // #when
    const result = await quote(AND_GATES);
    // #then
    expect({ ready: result.ready, needed: result.transistors.needed }).toEqual({
      ready: true,
      needed: { nand: 2n, latch: 0n },
    });
  });

  it("blocks a dry run that reverts for a reason no local check explains", async () => {
    // #given a processor whose TAPEOUT_FEE no longer matches what it reported
    chain.tapeoutError = reverted("tapeout fee");
    // #when
    const result = await quote();
    // #then
    expect({
      blockers: result.blockers,
      predictedCircuitId: result.predictedCircuitId,
      dryRunError: result.dryRunError,
    }).toEqual({
      blockers: [
        "A dry run of this tape-out on X Layer failed: The tape-out fee must equal the processor's TAPEOUT_FEE exactly. Read the fee again and retry.",
      ],
      predictedCircuitId: null,
      dryRunError: {
        code: "TAPEOUT_FEE",
        message:
          "The tape-out fee must equal the processor's TAPEOUT_FEE exactly. Read the fee again and retry.",
        retryable: true,
      },
    });
  });

  it("blocks a tape-out whose gas X Layer cannot estimate though the dry run passed", async () => {
    // #given
    chain.estimateError = reverted("estimate refused");
    // #when
    const result = await quote();
    // #then
    expect({
      blockers: result.blockers,
      gasLimit: result.gasLimit,
      maxCostWei: result.maxCostWei,
    }).toEqual({
      blockers: [
        "X Layer could not estimate the gas for this tape-out: Something went wrong talking to X Layer. The local simulator still works; retry.",
      ],
      gasLimit: null,
      maxCostWei: null,
    });
  });

  it.each([
    {
      change: "the factory proxy points at new logic",
      apply: (): void => {
        chain.factoryImplementation = STRANGER;
      },
      difference: `the factory implementation is ${STRANGER}, not ${PINNED_IMPLEMENTATIONS.factoryImplementation}`,
    },
    {
      change: "the transistors beacon was upgraded",
      apply: (): void => {
        chain.transistorsImplementation = STRANGER;
      },
      difference: `the transistors implementation is ${STRANGER}, not ${PINNED_IMPLEMENTATIONS.transistorsImplementation}`,
    },
    {
      change: "the circuits beacon was upgraded",
      apply: (): void => {
        chain.circuitsImplementation = STRANGER;
      },
      difference: `the circuits implementation is ${STRANGER}, not ${PINNED_IMPLEMENTATIONS.circuitsImplementation}`,
    },
    {
      change: "the circuits implementation runs other code",
      apply: (): void => {
        chain.circuitsCode = OTHER_CODE;
      },
      difference: `the circuits code hash is ${keccak256(OTHER_CODE)}, not ${PINNED_IMPLEMENTATIONS.circuitsCodeHash}`,
    },
  ])("blocks publishing when $change", async ({ apply, difference }) => {
    // #given
    apply();
    // #when
    const result = await quote();
    // #then
    expect({
      ok: result.implementation.ok,
      blockers: result.blockers,
    }).toEqual({
      ok: false,
      blockers: [
        `TapeOut's contracts on X Layer have changed since GateQuest reviewed them: ${difference}. Publishing stays off until the new code has been reviewed.`,
      ],
    });
  });

  it("names only the changed implementations when the processors stopped answering because of them", async () => {
    // #given the circuits beacon pointed at an address with no code, so every processor answers 0x
    chain.circuitsImplementation = STRANGER;
    chain.circuitsCode = "0x";
    chain.processorsSilent = true;
    // #when
    const result = await quote();
    // #then
    expect(result.blockers).toEqual([
      `TapeOut's contracts on X Layer have changed since GateQuest reviewed them: the circuits implementation is ${STRANGER}, not ${PINNED_IMPLEMENTATIONS.circuitsImplementation}; the circuits code hash is ${keccak256("0x")}, not ${PINNED_IMPLEMENTATIONS.circuitsCodeHash}. Publishing stays off until the new code has been reviewed.`,
    ]);
  });

  it("leaves out everything read from TapeOut's contracts once their implementations changed", async () => {
    // #given
    chain.circuitsImplementation = STRANGER;
    // #when
    const result = await quote();
    // #then
    expect({
      registered: result.registered,
      cpuName: result.cpuName,
      processorCodeHash: result.processorCodeHash,
      children: result.children,
      fee: result.fee,
      predictedCircuitId: result.predictedCircuitId,
      expectedInfo: result.expectedInfo,
    }).toEqual({
      registered: false,
      cpuName: null,
      processorCodeHash: null,
      children: [],
      fee: null,
      predictedCircuitId: null,
      expectedInfo: null,
    });
  });
});

describe("quoteTapeout failures", () => {
  it("rejects when no RPC answers, instead of quoting from partial reads", async () => {
    // #given
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed");
    });
    // #when
    const error = await rejection(quote());
    // #then
    expect(error).toMatchObject({ code: "RPC_UNAVAILABLE" });
  });

  it("rejects when the dry run gets no answer, instead of calling the tape-out blocked", async () => {
    // #given an endpoint that stays overloaded for the dry run only
    vi.stubGlobal(
      "fetch",
      async (input: string | URL | Request, init?: RequestInit) => {
        const body: unknown = JSON.parse(String(init?.body));
        const overloaded =
          isRequest(body) &&
          body.method === "eth_call" &&
          isCall(body.params[0]) &&
          body.params[0].from !== undefined;
        return overloaded
          ? new Response("503 Service Unavailable", { status: 503 })
          : chain.fetch(input, init);
      },
    );
    // #when
    const error = await rejection(quote());
    // #then
    expect(error).toMatchObject({ code: "RPC_UNAVAILABLE", retryable: true });
  });

  it("refuses an endpoint that is not X Layer", async () => {
    // #given an endpoint serving BNB Smart Chain
    chain.chainId = 56;
    // #when
    const error = await rejection(quote());
    // #then
    expect(error).toMatchObject({ code: "WRONG_CHAIN" });
  });

  it("rejects with ABORTED when the caller cancels it", async () => {
    // #given
    const controller = new AbortController();
    controller.abort();
    // #when
    const error = await rejection(
      quoteTapeout({
        cpu: CPU0,
        netlist: XOR_PARENT,
        from: WALLET,
        rpcUrls: RPC_URLS,
        signal: controller.signal,
      }),
    );
    // #then
    expect(error).toMatchObject({ code: "ABORTED" });
  });

  it("refuses a local endpoint unless allowLocalFork is set", async () => {
    // #given / #when
    const error = await rejection(
      quoteTapeout({
        cpu: CPU0,
        netlist: XOR_PARENT,
        from: WALLET,
        rpcUrls: FORK_URLS,
      }),
    );
    // #then
    expect(error).toBeInstanceOf(RangeError);
  });

  it("rejects a wallet address that is not 20 bytes of hex", async () => {
    // #given / #when
    const error = await rejection(
      quoteTapeout({
        cpu: CPU0,
        netlist: XOR_PARENT,
        from: "0x1234",
        rpcUrls: RPC_URLS,
      }),
    );
    // #then
    expect(error).toBeInstanceOf(RangeError);
  });

  it("rejects a pin count tapeout cannot take as a uint32", async () => {
    // #given / #when
    const error = await rejection(quote({ ...XOR_PARENT, nIn: -1 }));
    // #then
    expect(error).toBeInstanceOf(RangeError);
  });
});

describe("tapeoutTransaction", () => {
  it("builds the call fork-verified for this parent, from the quoted wallet, with the fee and the padded gas limit", async () => {
    // #given
    const ready = await quote();
    // #when
    const transaction = tapeoutTransaction(ready);
    // #then
    expect(transaction).toEqual({
      chainId: 196,
      from: WALLET,
      to: CPU0,
      data: FORK_VERIFIED_CALLDATA,
      value: FEE,
      gas: GAS_LIMIT,
    });
  });

  it("refuses a quote that is not ready, naming what blocks it", async () => {
    // #given
    const blocked = await quote(TOGGLE_LATCH);
    // #when / #then
    expect(() => tapeoutTransaction(blocked)).toThrow(
      /not ready to sign: Taping out this netlist burns 1 LATCH transistor/,
    );
  });

  it("refuses a copy of a ready quote that points at another processor", async () => {
    // #given
    const ready = await quote();
    // #when / #then
    expect(() => tapeoutTransaction({ ...ready, cpu: LOOKALIKE })).toThrow(
      /exactly as quoteTapeout returned it/,
    );
  });

  it("refuses a blocked quote dressed up as ready", async () => {
    // #given a quote blocked by a beacon upgrade
    chain.circuitsImplementation = STRANGER;
    const blocked = await quote();
    // #when / #then
    expect(() =>
      tapeoutTransaction({
        ...blocked,
        ready: true,
        blockers: [],
        fee: FEE,
        gasLimit: GAS_LIMIT,
      }),
    ).toThrow(/exactly as quoteTapeout returned it/);
  });

  it("refuses a quote older than QUOTE_MAX_AGE_MS, so it is taken again before the wallet signs", async () => {
    // #given a ready quote, and a clock QUOTE_MAX_AGE_MS + 1 ms later
    const ready = await quote();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(ready.issuedAt + QUOTE_MAX_AGE_MS + 1);
    // #when / #then
    expect(() => tapeoutTransaction(ready)).toThrow(
      /Quote again right before sending/,
    );
  });
});

describe("confirmTapeout", () => {
  /** Quotes the XOR parent, mines its tape-out as `mined` describes, and confirms it against XOR's truth table. */
  async function confirm(mined: Mined = {}): Promise<TapeoutConfirmation> {
    const ready = await quote();
    const txHash = mine(ready, mined);
    return confirmTapeout({
      txHash,
      quote: ready,
      expectedTruthTable: XOR_TABLE,
      rpcUrls: RPC_URLS,
    });
  }

  it("verifies a tape-out whose events, netlist, circuitInfo and every row match", async () => {
    // #given / #when
    const confirmation = await confirm();
    // #then
    expect(confirmation.status).toBe("PUBLISHED_VERIFIED");
  });

  it("reports the transaction, the block, the new circuit, its author, the gas and the total paid", async () => {
    // #given
    const ready = await quote();
    const txHash = mine(ready);
    // #when
    const confirmation = await confirmTapeout({
      txHash,
      quote: ready,
      expectedTruthTable: XOR_TABLE,
      rpcUrls: RPC_URLS,
    });
    // #then
    expect(confirmation).toMatchObject({
      network: "x-layer",
      txHash,
      blockNumber: MINED_BLOCK,
      circuitId: NEW_ID,
      author: WALLET,
      gasUsed: GAS_USED,
      effectiveGasPrice: GAS_PRICE,
      feePaidWei: FEE + GAS_USED * GAS_PRICE,
    });
  });

  it("lists every check it ran", async () => {
    // #given / #when
    const confirmation = await confirm();
    // #then
    expect(
      "checks" in confirmation
        ? confirmation.checks.map(({ id, outcome }) => [id, outcome])
        : [],
    ).toEqual([
      ["transaction", "pass"],
      ["implementation", "pass"],
      ["events", "pass"],
      ["netlist", "pass"],
      ["circuitInfo", "pass"],
      ["evaluation", "pass"],
    ]);
  });

  it("keeps the on-chain evaluation of every row, read at one block", async () => {
    // #given / #when
    const confirmation = await confirm();
    // #then
    expect(
      "evaluations" in confirmation
        ? confirmation.evaluations.map(({ id, outputs, blockNumber }) => ({
            id,
            outputs,
            blockNumber,
          }))
        : [],
    ).toEqual(
      XOR_TABLE.map((outputs) => ({
        id: NEW_ID,
        outputs,
        blockNumber: MINED_BLOCK,
      })),
    );
  });

  it("adds the L1 data fee the receipt reports to what the wallet paid", async () => {
    // #given / #when
    const confirmation = await confirm({ l1Fee: numberToHex(10n ** 10n) });
    // #then
    expect("feePaidWei" in confirmation && confirmation.feePaidWei).toBe(
      FEE + GAS_USED * GAS_PRICE + 10n ** 10n,
    );
  });

  it("adds the operator fee a receipt reports, as the GasPriceOracle prices it at the receipt's block", async () => {
    // #given an OP Stack receipt with an operator fee, which the oracle prices at 123,456 wei
    chain.operatorFee = 123_456n;
    // #when
    const confirmation = await confirm({
      operatorFee: { scalar: 1_000n, constant: 0n },
    });
    // #then
    expect("feePaidWei" in confirmation && confirmation.feePaidWei).toBe(
      FEE + GAS_USED * GAS_PRICE + 123_456n,
    );
  });

  it("takes the circuit from the processor's own logs and ignores a look-alike's", async () => {
    // #given a look-alike that emits a TapedOut and a mint for circuit #999 in the same transaction
    const logs = [
      tapedOutLog(LOOKALIKE, 999n, WALLET),
      mintLog(LOOKALIKE, WALLET, 999n),
      mintLog(CPU0, WALLET, NEW_ID),
      tapedOutLog(CPU0, NEW_ID, WALLET),
    ];
    // #when
    const confirmation = await confirm({ logs });
    // #then
    expect({
      status: confirmation.status,
      circuitId: "circuitId" in confirmation && confirmation.circuitId,
    }).toEqual({ status: "PUBLISHED_VERIFIED", circuitId: NEW_ID });
  });

  it("fails a publish whose only TapedOut comes from a look-alike", async () => {
    // #given
    const logs = [
      tapedOutLog(LOOKALIKE, NEW_ID, WALLET),
      mintLog(LOOKALIKE, WALLET, NEW_ID),
    ];
    // #when
    const confirmation = await confirm({ logs, stored: null });
    // #then
    expect(confirmation).toMatchObject({
      status: "PUBLISH_FAILED",
      circuitId: null,
      reverted: false,
      reason:
        "The transaction went through, but it taped out no circuit on processor 0x839b…574e, so it is not the tape-out this quote prepared.",
    });
  });

  it("leaves it unverified when the netlist read back differs from the quoted bytes", async () => {
    // #given
    const stored: FakeCircuit = {
      info: [2, 1, 0, 4],
      netlist:
        "0x02839bdd6fa7a66416a609a735e11de5411b98574e00000000000000010201000003000002",
      evalTable: XOR_EVAL,
    };
    // #when
    const confirmation = await confirm({ stored });
    // #then
    expect({
      status: confirmation.status,
      failed: failedChecks(confirmation),
    }).toEqual({ status: "PUBLISHED_UNVERIFIED", failed: ["netlist"] });
  });

  it("leaves it unverified when circuitInfo differs from what was quoted", async () => {
    // #given
    const stored: FakeCircuit = {
      info: [2, 1, 0, 5],
      netlist:
        "0x02839bdd6fa7a66416a609a735e11de5411b98574e00000000000000010201000002000003",
      evalTable: XOR_EVAL,
    };
    // #when
    const confirmation = await confirm({ stored });
    // #then
    expect({
      status: confirmation.status,
      failed: failedChecks(confirmation),
    }).toEqual({ status: "PUBLISHED_UNVERIFIED", failed: ["circuitInfo"] });
  });

  it("leaves it unverified when a row on chain differs from the expected truth table", async () => {
    // #given a circuit that answers OR instead of XOR
    const stored: FakeCircuit = {
      info: [2, 1, 0, 4],
      netlist:
        "0x02839bdd6fa7a66416a609a735e11de5411b98574e00000000000000010201000002000003",
      evalTable: { ...XOR_EVAL, "0x03": "0x01" },
    };
    // #when
    const confirmation = await confirm({ stored });
    // #then
    expect(checkOf(confirmation, "evaluation")).toEqual({
      id: "evaluation",
      outcome: "fail",
      detail: `X Layer's outputs at block ${grouped(MINED_BLOCK)} differ from the expected truth table in 1 row of 4; for inputs 0x03 it gave [1] where [0] was expected.`,
    });
  });

  it("leaves it unverified when the processor minted the circuit to nobody", async () => {
    // #given
    const confirmation = await confirm({
      logs: [tapedOutLog(CPU0, NEW_ID, WALLET)],
    });
    // #then
    expect({
      status: confirmation.status,
      failed: failedChecks(confirmation),
    }).toEqual({ status: "PUBLISHED_UNVERIFIED", failed: ["events"] });
  });

  it("leaves it unverified when another wallet sent the quoted call", async () => {
    // #given / #when
    const confirmation = await confirm({ from: STRANGER });
    // #then
    expect({
      status: confirmation.status,
      failed: failedChecks(confirmation),
    }).toEqual({
      status: "PUBLISHED_UNVERIFIED",
      failed: ["transaction", "events"],
    });
  });

  it("leaves it unverified when the processor reports two tape-outs in one transaction", async () => {
    // #given
    const logs = [
      mintLog(CPU0, WALLET, NEW_ID),
      tapedOutLog(CPU0, NEW_ID, WALLET),
      mintLog(CPU0, WALLET, NEW_ID + 1n),
      tapedOutLog(CPU0, NEW_ID + 1n, WALLET),
    ];
    // #when
    const confirmation = await confirm({ logs });
    // #then
    expect(checkOf(confirmation, "events")).toEqual({
      id: "events",
      outcome: "fail",
      detail:
        "The tape-out's events do not match the quote: the processor emitted 2 TapedOut events where one was expected.",
    });
  });

  it.each([
    {
      change: "the circuits beacon moved",
      apply: (): void => {
        chain.circuitsImplementation = STRANGER;
      },
    },
    {
      change: "the processor's code changed",
      apply: (): void => {
        chain.codes.set(lower(CPU0), OTHER_CODE);
      },
    },
  ])("leaves it unverified when $change between the quote and the receipt", async ({
    apply,
  }) => {
    // #given a ready quote, then the change, then the tape-out it prepared
    const ready = await quote();
    apply();
    const txHash = mine(ready);
    // #when
    const confirmation = await confirmTapeout({
      txHash,
      quote: ready,
      expectedTruthTable: XOR_TABLE,
      rpcUrls: RPC_URLS,
    });
    // #then
    expect({
      status: confirmation.status,
      failed: failedChecks(confirmation),
    }).toEqual({ status: "PUBLISHED_UNVERIFIED", failed: ["implementation"] });
  });

  it("reads TapeOut's implementations at the receipt's block", async () => {
    // #given / #when
    await confirm();
    // #then
    expect(chain.requestsFor("eth_getStorageAt").at(-1)?.params).toEqual([
      X_LAYER.factory,
      EIP1967_IMPLEMENTATION_SLOT,
      numberToHex(MINED_BLOCK),
    ]);
  });

  it("reads the circuit back at the receipt's block", async () => {
    // #given / #when
    await confirm();
    // #then
    expect(
      chain
        .callsTo(CPU0)
        .filter(
          (request) =>
            isCall(request.params[0]) &&
            request.params[0].data ===
              encodeFunctionData({
                abi: circuitsAbi,
                functionName: "netlist",
                args: [NEW_ID],
              }),
        )
        .map((request) => request.params[1]),
    ).toEqual([numberToHex(MINED_BLOCK)]);
  });

  it("says a circuit the RPC node does not show yet is not visible yet, instead of blaming its address", async () => {
    // #given an RPC node one block behind the receipt
    const ready = await quote();
    const txHash = mine(ready);
    chain.headBlock = MINED_BLOCK - 1n;
    // #when
    const confirmation = await confirmTapeout({
      txHash,
      quote: ready,
      expectedTruthTable: XOR_TABLE,
      rpcUrls: RPC_URLS,
    });
    // #then
    expect(checkOf(confirmation, "netlist")?.detail).toBe(
      `Circuit #${NEW_ID}'s netlist is not visible on the RPC node at block ${grouped(MINED_BLOCK)} yet. Check again in a moment.`,
    );
  });

  it("leaves it unverified when the circuit cannot be read back, so it can be confirmed again", async () => {
    // #given an endpoint that stops answering eth_call once the receipt is in
    const ready = await quote();
    const txHash = mine(ready);
    vi.stubGlobal(
      "fetch",
      async (input: string | URL | Request, init?: RequestInit) => {
        const body: unknown = JSON.parse(String(init?.body));
        return isRequest(body) && body.method === "eth_call"
          ? new Response("bad gateway", { status: 400 })
          : chain.fetch(input, init);
      },
    );
    // #when
    const confirmation = await confirmTapeout({
      txHash,
      quote: ready,
      expectedTruthTable: XOR_TABLE,
      rpcUrls: RPC_URLS,
    });
    // #then
    expect({
      status: confirmation.status,
      failed: failedChecks(confirmation),
    }).toEqual({
      status: "PUBLISHED_UNVERIFIED",
      failed: ["implementation", "netlist", "circuitInfo", "evaluation"],
    });
  });

  it("still returns the mined tape-out when its transaction cannot be read, with the fee left unknown", async () => {
    // #given an endpoint that stays overloaded for eth_getTransactionByHash once the receipt is in
    const ready = await quote();
    const txHash = mine(ready);
    stubMethod(
      "eth_getTransactionByHash",
      async () => new Response("503 Service Unavailable", { status: 503 }),
    );
    // #when
    const confirmation = await confirmTapeout({
      txHash,
      quote: ready,
      expectedTruthTable: XOR_TABLE,
      rpcUrls: RPC_URLS,
    });
    // #then
    expect({
      status: confirmation.status,
      failed: failedChecks(confirmation),
      feePaidWei: "feePaidWei" in confirmation && confirmation.feePaidWei,
    }).toEqual({
      status: "PUBLISHED_UNVERIFIED",
      failed: ["transaction"],
      feePaidWei: null,
    });
  });

  it("still returns the mined tape-out, unverified, when the caller cancels after the receipt", async () => {
    // #given a caller that cancels while the transaction is read
    const ready = await quote();
    const txHash = mine(ready);
    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      async (input: string | URL | Request, init?: RequestInit) => {
        const body: unknown = JSON.parse(String(init?.body));
        if (isRequest(body) && body.method === "eth_getTransactionByHash") {
          controller.abort();
        }
        return chain.fetch(input, init);
      },
    );
    // #when
    const confirmation = await confirmTapeout({
      txHash,
      quote: ready,
      expectedTruthTable: XOR_TABLE,
      rpcUrls: RPC_URLS,
      signal: controller.signal,
    });
    // #then
    expect(confirmation.status).toBe("PUBLISHED_UNVERIFIED");
  });

  it("requires an expected truth table for a circuit without state of up to 8 inputs, before it waits", async () => {
    // #given
    const ready = await quote();
    const before = chain.requests.length;
    // #when
    const error = await rejection(
      confirmTapeout({
        txHash: keccak256(toHex("no table")),
        quote: ready,
        rpcUrls: RPC_URLS,
        timeoutMs: 600,
      }),
    );
    // #then
    expect({
      error: error instanceof RangeError,
      requests: chain.requests.length - before,
    }).toEqual({ error: true, requests: 0 });
  });

  it.each([
    {
      circuit: "a LATCH circuit, which eval cannot run",
      netlist: TOGGLE_LATCH,
      transistor: 1n,
      table: [[0]] satisfies Bit[][],
    },
    {
      circuit: "a circuit with more than 8 inputs",
      netlist: WIDE_NAND,
      transistor: 0n,
      table: Array.from({ length: 512 }, (): Bit[] => [0]),
    },
  ])("refuses an expected truth table it would not use, for $circuit", async ({
    netlist,
    transistor,
    table,
  }) => {
    // #given one transistor of the kind the circuit burns
    chain.hold(WALLET, transistor, 1n);
    const ready = await quote(netlist);
    const before = chain.requests.length;
    // #when
    const error = await rejection(
      confirmTapeout({
        txHash: keccak256(toHex("unused table")),
        quote: ready,
        expectedTruthTable: table,
        rpcUrls: RPC_URLS,
        timeoutMs: 600,
      }),
    );
    // #then
    expect({
      error: error instanceof RangeError,
      requests: chain.requests.length - before,
    }).toEqual({ error: true, requests: 0 });
  });

  it("reports a LATCH circuit as stored, not verified, since eval cannot run it", async () => {
    // #given a ready LATCH circuit
    chain.hold(WALLET, 1n, 1n);
    const ready = await quote(TOGGLE_LATCH);
    const txHash = mine(ready, {
      stored: { info: [0, 1, 1, 1], netlist: ready.bytes },
      logs: [
        mintLog(CPU0, WALLET, NEW_ID),
        tapedOutLog(CPU0, NEW_ID, WALLET, 1, 1),
      ],
    });
    // #when
    const confirmation = await confirmTapeout({
      txHash,
      quote: ready,
      rpcUrls: RPC_URLS,
    });
    // #then
    expect({
      status: confirmation.status,
      evaluation: checkOf(confirmation, "evaluation")?.outcome,
    }).toEqual({ status: "PUBLISHED_STORED", evaluation: "skipped" });
  });

  it("reports a circuit with more than 8 inputs as stored, not verified", async () => {
    // #given a ready 9-input circuit built from one NAND
    chain.hold(WALLET, 0n, 1n);
    const ready = await quote(WIDE_NAND);
    const txHash = mine(ready, {
      stored: { info: [9, 1, 0, 1], netlist: ready.bytes },
      logs: [
        mintLog(CPU0, WALLET, NEW_ID),
        tapedOutLog(CPU0, NEW_ID, WALLET, 1, 0),
      ],
    });
    // #when
    const confirmation = await confirmTapeout({
      txHash,
      quote: ready,
      rpcUrls: RPC_URLS,
    });
    // #then
    expect(confirmation.status).toBe("PUBLISHED_STORED");
  });

  it("says why a circuit with more than 8 inputs is not evaluated", async () => {
    // #given a ready 9-input circuit built from one NAND
    chain.hold(WALLET, 0n, 1n);
    const ready = await quote(WIDE_NAND);
    const txHash = mine(ready, {
      stored: { info: [9, 1, 0, 1], netlist: ready.bytes },
      logs: [
        mintLog(CPU0, WALLET, NEW_ID),
        tapedOutLog(CPU0, NEW_ID, WALLET, 1, 0),
      ],
    });
    // #when
    const confirmation = await confirmTapeout({
      txHash,
      quote: ready,
      rpcUrls: RPC_URLS,
    });
    // #then
    expect(checkOf(confirmation, "evaluation")).toEqual({
      id: "evaluation",
      outcome: "skipped",
      detail:
        "Not evaluated, so not verified: the circuit has 9 inputs, and rows are compared on chain only for circuits of up to 8 inputs.",
    });
  });

  it("polls for the receipt until it appears", async () => {
    // #given a transaction that is mined after two polls
    chain.pendingPolls = 2;
    // #when
    const confirmation = await confirm();
    // #then
    expect({
      status: confirmation.status,
      polls: chain.requestsFor("eth_getTransactionReceipt").length,
    }).toEqual({ status: "PUBLISHED_VERIFIED", polls: 3 });
  });

  it("reports PENDING when no receipt arrives in time, saying the tape-out was sent and must not be sent again", async () => {
    // #given
    const ready = await quote();
    const txHash: Hex = keccak256(toHex("never mined"));
    // #when
    const confirmation = await confirmTapeout({
      txHash,
      quote: ready,
      expectedTruthTable: XOR_TABLE,
      rpcUrls: RPC_URLS,
      timeoutMs: 600,
    });
    // #then
    expect(confirmation).toEqual({
      status: "PENDING",
      network: "x-layer",
      txHash,
      reason: `Your tape-out was sent (tx ${shortHash(txHash)}), but X Layer has not mined it within 0.6 s. It may still be mined, or the wallet may have dropped or replaced it: check again, and don't send it a second time.`,
      cause: "not-mined",
    });
  });

  it("reports PENDING, keeping the hash, when no RPC answers a poll", async () => {
    // #given
    const ready = await quote();
    const txHash = keccak256(toHex("unreachable"));
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed");
    });
    // #when
    const confirmation = await confirmTapeout({
      txHash,
      quote: ready,
      expectedTruthTable: XOR_TABLE,
      rpcUrls: RPC_URLS,
      timeoutMs: 600,
    });
    // #then
    expect(confirmation).toEqual({
      status: "PENDING",
      network: "x-layer",
      txHash,
      reason: `Your tape-out was sent (tx ${shortHash(txHash)}), but no X Layer RPC answered, so it can't be confirmed yet. Check again in a moment, and don't send it a second time.`,
      cause: "no-answer",
    });
  });

  it("reports PENDING, keeping the hash, when the caller cancels while it waits", async () => {
    // #given
    const ready = await quote();
    chain.pendingPolls = Number.POSITIVE_INFINITY;
    const controller = new AbortController();
    const txHash = keccak256(toHex("cancelled"));
    const pending = confirmTapeout({
      txHash,
      quote: ready,
      expectedTruthTable: XOR_TABLE,
      rpcUrls: RPC_URLS,
      signal: controller.signal,
    });
    // #when
    setTimeout(() => controller.abort(), 50);
    // #then
    expect(await pending).toEqual({
      status: "PENDING",
      network: "x-layer",
      txHash,
      reason: `Your tape-out was sent (tx ${shortHash(txHash)}), but checking on it was cancelled before X Layer answered. It may already be mined: check again, and don't send it a second time.`,
      cause: "stopped",
    });
  });

  it("stops waiting at timeoutMs even while a receipt poll hangs", async () => {
    // #given an endpoint that never answers eth_getTransactionReceipt
    const ready = await quote();
    stubMethod("eth_getTransactionReceipt", async (init) => hang(init?.signal));
    const started = performance.now();
    // #when
    const confirmation = await confirmTapeout({
      txHash: keccak256(toHex("hung")),
      quote: ready,
      expectedTruthTable: XOR_TABLE,
      rpcUrls: RPC_URLS,
      timeoutMs: 600,
    });
    // #then the per-attempt RPC timeout is 10 s, so only the deadline can end the wait this soon
    expect({
      status: confirmation.status,
      soon: performance.now() - started < 5_000,
    }).toEqual({ status: "PENDING", soon: true });
  });

  it("explains a reverted tape-out by replaying it", async () => {
    // #given a wallet that gave its transistors away before the tape-out landed
    const revertWith = insufficientBalance(WALLET, 0n, 2n, 0n);
    // #when
    const confirmation = await confirm({
      status: "0x0",
      logs: [],
      stored: null,
      revertWith,
    });
    // #then
    expect(confirmation).toMatchObject({
      status: "PUBLISH_FAILED",
      circuitId: null,
      author: null,
      reverted: true,
      reason:
        "The tape-out reverted, so nothing was published and its value stayed in the wallet; only gas was spent. Your wallet holds too few NAND or LATCH transistors on this processor. Mint more, then tape out again.",
      error: { code: "INSUFFICIENT_TRANSISTORS" },
    });
  });

  it("replays a reverted tape-out on the state of the block before it", async () => {
    // #given
    const revertWith = reverted("tapeout fee");
    // #when
    await confirm({ status: "0x0", logs: [], stored: null, revertWith });
    // #then
    expect(tapeoutCalls().at(-1)?.params.slice(1)).toEqual([
      numberToHex(MINED_BLOCK - 1n),
      { [WALLET]: { balance: numberToHex(DRY_RUN_BALANCE) } },
    ]);
  });

  it("charges a reverted tape-out its gas only", async () => {
    // #given
    const revertWith = reverted("tapeout fee");
    // #when
    const confirmation = await confirm({
      status: "0x0",
      logs: [],
      stored: null,
      revertWith,
    });
    // #then
    expect("feePaidWei" in confirmation && confirmation.feePaidWei).toBe(
      GAS_USED * GAS_PRICE,
    );
  });

  it("says a reverted tape-out ran out of gas when it used its whole limit", async () => {
    // #given / #when
    const confirmation = await confirm({
      status: "0x0",
      logs: [],
      stored: null,
      gas: 200_000n,
      gasUsed: 200_000n,
    });
    // #then
    expect("reason" in confirmation && confirmation.reason).toBe(
      "The tape-out reverted, so nothing was published and its value stayed in the wallet; only gas was spent. It ran out of gas: it used 200000 of its 200000 gas limit.",
    );
  });

  it("says when a replay of the reverted tape-out does not revert", async () => {
    // #given / #when
    const confirmation = await confirm({
      status: "0x0",
      logs: [],
      stored: null,
    });
    // #then
    expect(confirmation).toMatchObject({
      status: "PUBLISH_FAILED",
      reason:
        "The tape-out reverted, so nothing was published and its value stayed in the wallet; only gas was spent. Replayed on the block before, it did not revert, so a transaction earlier in its own block changed something it relied on.",
      error: null,
    });
  });

  it("says a reverted transaction that is not the quoted tape-out is not it, instead of explaining a revert", async () => {
    // #given another wallet's reverted transaction to an account, with no calldata and no value
    const ready = await quote();
    const txHash = mine(ready, {
      status: "0x0",
      logs: [],
      stored: null,
      from: STRANGER,
      sent: { to: SOMEONE, input: "0x", value: 0n },
    });
    // #when
    const confirmation = await confirmTapeout({
      txHash,
      quote: ready,
      expectedTruthTable: XOR_TABLE,
      rpcUrls: RPC_URLS,
    });
    // #then
    expect("reason" in confirmation && confirmation.reason).toBe(
      `Transaction ${shortHash(txHash)} is not the tape-out this quote prepared: it was sent by ${STRANGER}, not by the quoted wallet ${WALLET}; it was sent to ${SOMEONE}, not to processor ${CPU0}; its calldata is not the quoted tapeout call; it carried 0 OKB instead of the quoted publishing fee of 0.0013 OKB. It reverted, so it published nothing.`,
    );
  });

  it("still reports a reverted tape-out when no RPC answers the replay", async () => {
    // #given an endpoint that answers everything but eth_call pinned to a past block
    const ready = await quote();
    const txHash = mine(ready, { status: "0x0", logs: [], stored: null });
    vi.stubGlobal(
      "fetch",
      async (input: string | URL | Request, init?: RequestInit) => {
        const body: unknown = JSON.parse(String(init?.body));
        return isRequest(body) &&
          body.method === "eth_call" &&
          body.params[1] !== "latest"
          ? new Response("bad gateway", { status: 502 })
          : chain.fetch(input, init);
      },
    );
    // #when
    const confirmation = await confirmTapeout({
      txHash,
      quote: ready,
      expectedTruthTable: XOR_TABLE,
      rpcUrls: RPC_URLS,
    });
    // #then
    expect(confirmation).toMatchObject({
      status: "PUBLISH_FAILED",
      reason:
        "The tape-out reverted, so nothing was published and its value stayed in the wallet; only gas was spent. Its cause could not be read: X Layer did not answer a replay of it.",
      error: null,
    });
  });

  it("marks a quote taken through a local fork as the fork's", async () => {
    // #given / #when
    const result = await quoteTapeout({
      cpu: CPU0,
      netlist: XOR_PARENT,
      from: WALLET,
      rpcUrls: FORK_URLS,
      allowLocalFork: true,
    });
    // #then
    expect(result.network).toBe("local-fork");
  });

  it("names the local fork, not X Layer, in what it says a fork evaluated", async () => {
    // #given a tape-out quoted and confirmed through a local fork
    const ready = await quoteTapeout({
      cpu: CPU0,
      netlist: XOR_PARENT,
      from: WALLET,
      rpcUrls: FORK_URLS,
      allowLocalFork: true,
    });
    const txHash = mine(ready);
    // #when
    const confirmation = await confirmTapeout({
      txHash,
      quote: ready,
      expectedTruthTable: XOR_TABLE,
      rpcUrls: FORK_URLS,
      allowLocalFork: true,
    });
    // #then
    expect({
      network: confirmation.network,
      evaluation: checkOf(confirmation, "evaluation")?.detail,
    }).toEqual({
      network: "local-fork",
      evaluation: `The local fork of X Layer evaluated all 4 rows at block ${grouped(MINED_BLOCK)}, and every one matches the expected truth table.`,
    });
  });

  it("refuses to confirm on X Layer a quote taken through a local fork", async () => {
    // #given
    const ready = await quoteTapeout({
      cpu: CPU0,
      netlist: XOR_PARENT,
      from: WALLET,
      rpcUrls: FORK_URLS,
      allowLocalFork: true,
    });
    // #when
    const error = await rejection(
      confirmTapeout({
        txHash: keccak256(toHex("fork quote")),
        quote: ready,
        expectedTruthTable: XOR_TABLE,
        rpcUrls: RPC_URLS,
        timeoutMs: 600,
      }),
    );
    // #then
    expect(error).toBeInstanceOf(RangeError);
  });

  it("rejects a transaction hash that is not 32 bytes of hex", async () => {
    // #given
    const ready = await quote();
    // #when
    const error = await rejection(
      confirmTapeout({
        txHash: "0x1234",
        quote: ready,
        expectedTruthTable: XOR_TABLE,
        rpcUrls: RPC_URLS,
      }),
    );
    // #then
    expect(error).toBeInstanceOf(RangeError);
  });

  it("rejects a quote that was not ready, since no transaction can have come from it", async () => {
    // #given
    const blocked = await quote(TOGGLE_LATCH);
    // #when
    const error = await rejection(
      confirmTapeout({
        txHash: keccak256(toHex("blocked")),
        quote: blocked,
        rpcUrls: RPC_URLS,
      }),
    );
    // #then
    expect(error).toBeInstanceOf(RangeError);
  });

  it("rejects an expected truth table with the wrong number of rows before it waits", async () => {
    // #given
    const ready = await quote();
    const before = chain.requests.length;
    // #when
    const error = await rejection(
      confirmTapeout({
        txHash: keccak256(toHex("short table")),
        quote: ready,
        expectedTruthTable: [[0], [1]],
        rpcUrls: RPC_URLS,
      }),
    );
    // #then
    expect({
      error: error instanceof RangeError,
      requests: chain.requests.length - before,
    }).toEqual({ error: true, requests: 0 });
  });
});

describe.skipIf(process.env.LIVE_RPC !== "1")(
  "live X Layer (LIVE_RPC=1)",
  () => {
    beforeEach(() => {
      vi.unstubAllGlobals();
    });

    it("quotes the REF-only parent of XOR #1 as ready for an address with no key, using read methods only", async () => {
      // #given the official X Layer RPC, and a wallet that exists only as a hash
      const rpcUrl = X_LAYER.rpcUrls[0];
      // #when
      const result = await quoteTapeout({
        cpu: CPU0,
        netlist: XOR_PARENT,
        from: WALLET,
        rpcUrls: [rpcUrl],
      });
      // #then
      console.info(
        `[live] quote at block ${result.blockNumber} on ${rpcUrl}: id ${result.predictedCircuitId}, gas limit ${result.gasLimit}, gas price ${result.gasPrice}, estimated cost ${result.maxCostWei} wei`,
      );
      expect({
        ready: result.ready,
        blockers: result.blockers,
        implementation: result.implementation.ok,
        processorCodeHash: result.processorCodeHash,
      }).toEqual({
        ready: true,
        blockers: [],
        implementation: true,
        processorCodeHash: PINNED_PROCESSOR_CODE_HASH,
      });
    }, 60_000);
  },
);
