import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionData,
  encodeFunctionResult,
  getAddress,
  keccak256,
  numberToHex,
  pad,
  toHex,
  zeroAddress,
} from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { circuitsAbi, factoryAbi, transistorsAbi, X_LAYER } from "./chain";
import implementationFixture from "./fixtures/circuits-implementation-code.json";
import processorFixture from "./fixtures/processor-proxy-code.json";
import transistorsFixture from "./fixtures/transistors-proxy-code.json";
import {
  beaconAbi,
  EIP1967_IMPLEMENTATION_SLOT,
  PINNED_IMPLEMENTATIONS,
  PINNED_TRANSISTORS_PROXY_CODE_HASH,
  TAPEOUT_BEACONS,
} from "./pins";
import {
  type CreateProcessorQuote,
  checkProcessorTerms,
  confirmCreateProcessor,
  confirmMint,
  createProcessorTransaction,
  MAX_STORY_LENGTH,
  MIN_LISTED_SUPPLY_CAP,
  type MintConfirmation,
  type MintQuote,
  mintTransactionFrom,
  type ProcessorConfirmation,
  type ProcessorTerms,
  quoteCreateProcessor,
  quoteMintTransistors,
} from "./processor-setup";
import { isHexData } from "./rpc";
import type { Address, Hex } from "./types";
import { QUOTE_MAX_AGE_MS } from "./write-path";

const RPC_URLS = ["https://rpc.example.test"];
/** An anvil fork's address, as the fork tests use one. The stub answers it like any other. */
const FORK_URLS = ["http://127.0.0.1:8545"];
const WALLET = syntheticAddress("wallet");
const STRANGER = syntheticAddress("stranger");
/** What createCPU makes in the tests: a processor and its transistors contract. */
const NEW_CIRCUITS = syntheticAddress("new circuits");
const NEW_TRANSISTORS = syntheticAddress("new transistors");
/** A registered processor with transistors left to mint, at 0.001 OKB each. */
const CPU: Address = syntheticAddress("processor");
const CPU_TRANSISTORS = syntheticAddress("processor transistors");
/** A copy of the transistors proxy that names CPU as its processor, though CPU names another. */
const COPY_TRANSISTORS = syntheticAddress("copied transistors");
/** A copy of the transistors proxy whose processor the factory never registered. */
const STRAY_TRANSISTORS = syntheticAddress("stray transistors");
const STRAY_CPU = syntheticAddress("stray processor");
const LOOKALIKE = syntheticAddress("look-alike factory");
const BLOCK = 73_686_416n;
const MINED_BLOCK = BLOCK + 2n;
/** factory.deployFee() and protocolFee() on X Layer at block 73,514,778 (write-path-verification.md section 2). */
const DEPLOY_FEE = 6_600_000_000_000_000n;
const PROTOCOL_FEE = 660_000_000_000_000n;
const GAS_PRICE = 20_000_001n;
/** eth_estimateGas of createCPU with the GateQuest terms on the fork, 2026-10-19 (gatequestProcessor.gasEstimate). */
const CREATE_ESTIMATE = 774_544n;
/** CREATE_ESTIMATE plus 20%, rounded up: the fork test's gas limit on 2026-10-20. */
const CREATE_GAS_LIMIT = 929_453n;
/** gasUsed of that createCPU on the fork (gatequestProcessor.receipt). */
const CREATE_GAS_USED = 762_934n;
const MINT_ESTIMATE = 114_749n;
const MINT_GAS_LIMIT = 137_699n;
const MINT_GAS_USED = 91_565n;
const MINT_PRICE = 1_000_000_000_000_000n;
const DRY_RUN_HEADROOM = 10n ** 18n;
const CIRCUITS_CODE = hex(implementationFixture.code);
const PROCESSOR_CODE = hex(processorFixture.code);
const TRANSISTORS_CODE = hex(transistorsFixture.code);
const OTHER_CODE: Hex = "0x6080604052";

const GATEQUEST: ProcessorTerms = {
  name: "GateQuest",
  symbol: "GQ",
  story:
    "Circuits that GateQuest learners publish by wiring together other people's published TapeOut circuits.",
  supplyCap: 10_000n,
  mintPrice: 0n,
};

function syntheticAddress(label: string): Address {
  return getAddress(
    `0x${keccak256(toHex(`gatequest/processor-setup.test/${label}`)).slice(-40)}`,
  );
}

function hex(value: string): Hex {
  if (!isHexData(value))
    throw new Error(`fixture value is not hex: ${value.slice(0, 20)}`);
  return value;
}

function lower(address: string): string {
  return address.toLowerCase();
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

function reverted(reason: string): RpcError {
  return {
    code: 3,
    message: `execution reverted: ${reason}`,
    data: `0x08c379a0${encodeAbiParameters([{ type: "string" }], [reason]).slice(2)}`,
  };
}

/** A processor as the stub serves it: its two contracts and their state. */
interface FakeProcessor extends ProcessorTerms {
  circuits: Address;
  transistors: Address;
  creator: Address;
  protocolFee: bigint;
  minted: bigint;
  /** What the processor's transistors() returns. */
  namesTransistors: Address;
}

/**
 * A JSON-RPC endpoint backed by an in-memory X Layer: the factory, both beacons, processors with
 * their transistors contracts, the GasPriceOracle, and the receipts a test mines. Reads take the
 * block they name: a processor createCPU made, and transistors a mint added, show up from
 * MINED_BLOCK on. Errors look like rpc.xlayer.tech's.
 */
class FakeXLayer {
  chainId = 196;
  readonly requests: RecordedRequest[] = [];
  readonly processors = new Map<string, FakeProcessor>();
  /** Contracts whose circuits() names a processor; by transistors address. */
  readonly transistorsOf = new Map<string, Address>();
  readonly registered = new Set<string>();
  readonly codes = new Map<string, Hex>();
  /** Transistor balances before anything is mined, by `${transistors}:${account}:${id}`. */
  readonly balances = new Map<string, bigint>();
  readonly receipts = new Map<string, unknown>();
  readonly transactions = new Map<string, unknown>();
  factoryImplementation: Address = PINNED_IMPLEMENTATIONS.factoryImplementation;
  circuitsImplementation: Address =
    PINNED_IMPLEMENTATIONS.circuitsImplementation;
  transistorsImplementation: Address =
    PINNED_IMPLEMENTATIONS.transistorsImplementation;
  circuitsCode: Hex = CIRCUITS_CODE;
  deployFee = DEPLOY_FEE;
  latestBlock = BLOCK;
  headBlock = MINED_BLOCK;
  /** The processor createCPU made in MINED_BLOCK, which reads at earlier blocks do not see. */
  created: FakeProcessor | null = null;
  /** What a mint mined in MINED_BLOCK added. */
  mintedInBlock: { key: string; amount: bigint } | null = null;
  /** What the factory credited back to a wallet's owed balance in MINED_BLOCK. */
  creditedInBlock = 0n;
  /** Forces every simulated createCPU or mint (dry run or replay) to fail this way. */
  callError?: RpcError;
  estimateError?: RpcError;
  pendingPolls = 0;

  constructor() {
    this.addProcessor({
      ...GATEQUEST,
      name: "Policy Processor",
      symbol: "POL",
      circuits: CPU,
      transistors: CPU_TRANSISTORS,
      creator: STRANGER,
      supplyCap: 100_000n,
      mintPrice: MINT_PRICE,
      protocolFee: PROTOCOL_FEE,
      minted: 71_100n,
      namesTransistors: CPU_TRANSISTORS,
    });
    this.transistorsOf.set(lower(COPY_TRANSISTORS), CPU);
    this.codes.set(lower(COPY_TRANSISTORS), TRANSISTORS_CODE);
    this.transistorsOf.set(lower(STRAY_TRANSISTORS), STRAY_CPU);
    this.codes.set(lower(STRAY_TRANSISTORS), TRANSISTORS_CODE);
  }

  addProcessor(processor: FakeProcessor): void {
    this.processors.set(lower(processor.circuits), processor);
    this.transistorsOf.set(lower(processor.transistors), processor.circuits);
    this.registered.add(lower(processor.circuits));
    this.codes.set(lower(processor.circuits), PROCESSOR_CODE);
    this.codes.set(lower(processor.transistors), TRANSISTORS_CODE);
  }

  hold(transistors: Address, account: Address, id: bigint, amount: bigint) {
    this.balances.set(balanceKey(transistors, account, id), amount);
  }

  requestsFor(method: string): RecordedRequest[] {
    return this.requests.filter((request) => request.method === method);
  }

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
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: body.id,
        ...this.answer(body.method, body.params),
      }),
    );
  };

  private answer(method: string, params: unknown[]): Outcome {
    switch (method) {
      case "eth_chainId":
        return { result: numberToHex(this.chainId) };
      case "eth_blockNumber":
        return { result: numberToHex(this.latestBlock) };
      case "eth_gasPrice":
        return { result: numberToHex(GAS_PRICE) };
      case "eth_getStorageAt": {
        const [address, slot, tag] = params;
        const isFactorySlot =
          typeof address === "string" &&
          lower(address) === lower(X_LAYER.factory) &&
          slot === EIP1967_IMPLEMENTATION_SLOT;
        return (
          this.unserved(tag) ?? {
            result: pad(isFactorySlot ? this.factoryImplementation : "0x00"),
          }
        );
      }
      case "eth_getCode": {
        const [address, tag] = params;
        return (
          this.unserved(tag) ?? {
            result:
              typeof address === "string"
                ? this.codeAt(address, this.blockOf(tag))
                : "0x",
          }
        );
      }
      case "eth_call": {
        const [call, tag, overrides] = params;
        if (!isCall(call)) throw new Error("the stub got a bad eth_call");
        return (
          this.unserved(tag) ??
          this.call(call, this.blockOf(tag), overrides, false)
        );
      }
      case "eth_estimateGas": {
        const [call, tag, overrides] = params;
        if (!isCall(call)) throw new Error("the stub got a bad estimate");
        if (this.estimateError) return { error: this.estimateError };
        return this.call(call, this.blockOf(tag), overrides, true);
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

  private blockOf(tag: unknown): bigint {
    return typeof tag === "string" && tag.startsWith("0x")
      ? BigInt(tag)
      : this.latestBlock;
  }

  /** op-geth's answer to a read pinned to a block it does not have yet. */
  private unserved(tag: unknown): Outcome | undefined {
    return typeof tag === "string" &&
      tag.startsWith("0x") &&
      BigInt(tag) > this.headBlock
      ? { error: { code: -32000, message: "header not found" } }
      : undefined;
  }

  private processorAt(circuits: string, block: bigint): FakeProcessor | null {
    const known = this.processors.get(lower(circuits));
    if (known) return known;
    const { created } = this;
    return created !== null &&
      lower(created.circuits) === lower(circuits) &&
      block >= MINED_BLOCK
      ? created
      : null;
  }

  private codeAt(address: string, block: bigint): Hex {
    const key = lower(address);
    if (key === lower(this.circuitsImplementation)) return this.circuitsCode;
    const { created } = this;
    if (created !== null && block >= MINED_BLOCK) {
      if (key === lower(created.circuits))
        return this.codes.get(key) ?? PROCESSOR_CODE;
      if (key === lower(created.transistors))
        return this.codes.get(key) ?? TRANSISTORS_CODE;
    }
    return this.codes.get(key) ?? "0x";
  }

  private call(
    call: CallObject,
    block: bigint,
    overrides: unknown,
    estimate: boolean,
  ): Outcome {
    const target = lower(call.to);
    if (target === lower(X_LAYER.factory)) {
      return this.factory(call, block, overrides, estimate);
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
    const processor = this.processorAt(target, block);
    if (processor !== null) return this.circuits(call, processor);
    const owner = this.transistorsOwner(target, block);
    if (owner !== undefined) {
      return this.transistors(call, owner, block, overrides, estimate);
    }
    return { result: "0x" };
  }

  /** The processor a transistors contract names in circuits(), when the contract exists at `block`. */
  private transistorsOwner(target: string, block: bigint): Address | undefined {
    const { created } = this;
    if (
      created !== null &&
      target === lower(created.transistors) &&
      block >= MINED_BLOCK
    ) {
      return created.circuits;
    }
    return this.transistorsOf.get(target);
  }

  private factory(
    call: CallObject,
    block: bigint,
    overrides: unknown,
    estimate: boolean,
  ): Outcome {
    const decoded = decodeFunctionData({ abi: factoryAbi, data: call.data });
    switch (decoded.functionName) {
      case "deployFee":
        return {
          result: encodeFunctionResult({
            abi: factoryAbi,
            functionName: "deployFee",
            result: this.deployFee,
          }),
        };
      case "isCPU": {
        const [circuits] = decoded.args;
        const created =
          this.created !== null &&
          lower(this.created.circuits) === lower(circuits) &&
          block >= MINED_BLOCK;
        return {
          result: encodeFunctionResult({
            abi: factoryAbi,
            functionName: "isCPU",
            result: created || this.registered.has(lower(circuits)),
          }),
        };
      }
      case "owed":
        return {
          result: encodeFunctionResult({
            abi: factoryAbi,
            functionName: "owed",
            result: block >= MINED_BLOCK ? this.creditedInBlock : 0n,
          }),
        };
      case "createCPU": {
        const funds = this.funds(call, overrides);
        if (funds) return { error: funds };
        if (BigInt(call.value ?? "0x0") < this.deployFee) {
          return { error: reverted("deploy fee") };
        }
        if (this.callError) return { error: this.callError };
        return estimate
          ? { result: numberToHex(CREATE_ESTIMATE) }
          : {
              result: encodeFunctionResult({
                abi: factoryAbi,
                functionName: "createCPU",
                result: [NEW_TRANSISTORS, NEW_CIRCUITS],
              }),
            };
      }
      default:
        throw new Error(`the stub factory has no ${decoded.functionName}`);
    }
  }

  private circuits(call: CallObject, processor: FakeProcessor): Outcome {
    const decoded = decodeFunctionData({ abi: circuitsAbi, data: call.data });
    switch (decoded.functionName) {
      case "name":
      case "symbol":
        return {
          result: encodeFunctionResult({
            abi: circuitsAbi,
            functionName: decoded.functionName,
            result:
              decoded.functionName === "name"
                ? processor.name
                : processor.symbol,
          }),
        };
      case "transistors":
        return {
          result: encodeFunctionResult({
            abi: circuitsAbi,
            functionName: "transistors",
            result: processor.namesTransistors,
          }),
        };
      default:
        throw new Error(`the stub processor has no ${decoded.functionName}`);
    }
  }

  private transistors(
    call: CallObject,
    circuits: Address,
    block: bigint,
    overrides: unknown,
    estimate: boolean,
  ): Outcome {
    const decoded = decodeFunctionData({
      abi: transistorsAbi,
      data: call.data,
    });
    const processor = this.processorAt(circuits, block);
    if (decoded.functionName === "circuits") {
      return {
        result: encodeFunctionResult({
          abi: transistorsAbi,
          functionName: "circuits",
          result: circuits,
        }),
      };
    }
    if (processor === null) {
      throw new Error(`the stub has no processor ${circuits}`);
    }
    const minted =
      processor.minted +
      (this.mintedInBlock !== null && block >= MINED_BLOCK
        ? this.mintedInBlock.amount
        : 0n);
    switch (decoded.functionName) {
      case "cpuName":
      case "story":
        return {
          result: encodeFunctionResult({
            abi: transistorsAbi,
            functionName: decoded.functionName,
            result:
              decoded.functionName === "story"
                ? processor.story
                : processor.name,
          }),
        };
      case "creator":
        return {
          result: encodeFunctionResult({
            abi: transistorsAbi,
            functionName: "creator",
            result: processor.creator,
          }),
        };
      case "mintPrice":
      case "protocolFee":
      case "supplyCap":
      case "minted":
        return {
          result: encodeFunctionResult({
            abi: transistorsAbi,
            functionName: decoded.functionName,
            result: {
              mintPrice: processor.mintPrice,
              protocolFee: processor.protocolFee,
              supplyCap: processor.supplyCap,
              minted,
            }[decoded.functionName],
          }),
        };
      case "balanceOf": {
        const [account, id] = decoded.args;
        return {
          result: encodeFunctionResult({
            abi: transistorsAbi,
            functionName: "balanceOf",
            result: this.balance(call.to, account, id, block),
          }),
        };
      }
      case "mint": {
        const funds = this.funds(call, overrides);
        if (funds) return { error: funds };
        const [id, amount] = decoded.args;
        if (id > 1n) return { error: reverted("bad id") };
        if (amount === 0n) return { error: reverted("zero") };
        if (minted + amount > processor.supplyCap) {
          return { error: reverted("supply cap") };
        }
        const cost = amount * processor.mintPrice + processor.protocolFee;
        if (BigInt(call.value ?? "0x0") < cost) {
          return { error: reverted("insufficient") };
        }
        if (this.callError) return { error: this.callError };
        return { result: estimate ? numberToHex(MINT_ESTIMATE) : "0x" };
      }
      default:
        throw new Error(`the stub transistors have no ${decoded.functionName}`);
    }
  }

  private balance(
    transistors: Address,
    account: Address,
    id: bigint,
    block: bigint,
  ): bigint {
    const key = balanceKey(transistors, account, id);
    const added =
      this.mintedInBlock?.key === key && block >= MINED_BLOCK
        ? this.mintedInBlock.amount
        : 0n;
    return (this.balances.get(key) ?? 0n) + added;
  }

  /** rpc.xlayer.tech's answer to a call its sender cannot pay for, as without a balance override. */
  private funds(call: CallObject, overrides: unknown): RpcError | undefined {
    const value = BigInt(call.value ?? "0x0");
    const balance = overrideBalance(overrides, call.from ?? zeroAddress);
    return balance < value
      ? {
          code: -32000,
          message: `insufficient funds for gas * price + value: have ${balance} want ${value}`,
        }
      : undefined;
  }
}

function balanceKey(
  transistors: Address,
  account: Address,
  id: bigint,
): string {
  return `${lower(transistors)}:${lower(account)}:${id}`;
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

function topics(encoded: readonly unknown[]): Hex[] {
  return encoded.map((topic) => hex(String(topic)));
}

function cpuCreatedLog(
  address: Address,
  terms: ProcessorTerms,
  creator: Address,
  circuits = NEW_CIRCUITS,
  transistors = NEW_TRANSISTORS,
): RpcLog {
  return {
    address,
    topics: topics(
      encodeEventTopics({
        abi: factoryAbi,
        eventName: "CPUCreated",
        args: { circuits, transistors, creator },
      }),
    ),
    data: encodeAbiParameters(
      [{ type: "string" }, { type: "uint256" }, { type: "uint256" }],
      [terms.name, terms.supplyCap, terms.mintPrice],
    ),
  };
}

function mintedLog(
  address: Address,
  to: Address,
  id: bigint,
  amount: bigint,
  paid: bigint,
): RpcLog {
  return {
    address,
    topics: topics(
      encodeEventTopics({
        abi: transistorsAbi,
        eventName: "Minted",
        args: { to, id },
      }),
    ),
    data: encodeAbiParameters(
      [{ type: "uint256" }, { type: "uint256" }],
      [amount, paid],
    ),
  };
}

function transferLog(
  address: Address,
  to: Address,
  id: bigint,
  amount: bigint,
): RpcLog {
  return {
    address,
    topics: topics(
      encodeEventTopics({
        abi: transistorsAbi,
        eventName: "TransferSingle",
        args: { operator: to, from: zeroAddress, to },
      }),
    ),
    data: encodeAbiParameters(
      [{ type: "uint256" }, { type: "uint256" }],
      [id, amount],
    ),
  };
}

interface Mined {
  status?: "0x1" | "0x0";
  logs?: RpcLog[];
  from?: Address;
  gas?: bigint;
  gasUsed?: bigint;
  /** Fields of the sent transaction that differ from the prepared one. */
  sent?: { to?: Address; input?: Hex; value?: bigint };
}

/** Puts a mined transaction and its receipt on the stub chain and returns its hash. */
function putMined(
  transaction: {
    from: Address;
    to: Address;
    data: Hex;
    value: bigint;
    gas: bigint;
  },
  defaults: { gasUsed: bigint; logs: RpcLog[] },
  mined: Mined,
): Hex {
  const hash = keccak256(
    toHex(`gatequest/processor-setup.test/${chain.receipts.size}`),
  );
  const from = mined.from ?? transaction.from;
  const to = mined.sent?.to ?? transaction.to;
  chain.latestBlock = MINED_BLOCK;
  chain.receipts.set(hash, {
    transactionHash: hash,
    status: mined.status ?? "0x1",
    blockNumber: numberToHex(MINED_BLOCK),
    gasUsed: numberToHex(mined.gasUsed ?? defaults.gasUsed),
    effectiveGasPrice: numberToHex(GAS_PRICE),
    from,
    to,
    l1Fee: "0x0",
    logs: mined.logs ?? defaults.logs,
  });
  chain.transactions.set(hash, {
    hash,
    from,
    to,
    input: mined.sent?.input ?? transaction.data,
    value: numberToHex(mined.sent?.value ?? transaction.value),
    gas: numberToHex(mined.gas ?? transaction.gas),
    blockNumber: numberToHex(MINED_BLOCK),
  });
  return hash;
}

/**
 * Mines createProcessorTransaction(quote) as `mined` describes. The processor it makes carries
 * `stored`, the quoted terms unless a test says otherwise, and shows up from MINED_BLOCK on.
 */
function mineCreate(
  quote: CreateProcessorQuote,
  mined: Mined & { stored?: Partial<FakeProcessor> | null } = {},
): Hex {
  const transaction = createProcessorTransaction(quote);
  const creator = mined.from ?? quote.from;
  if (mined.stored !== null && (mined.status ?? "0x1") === "0x1") {
    chain.created = {
      ...quote.terms,
      circuits: NEW_CIRCUITS,
      transistors: NEW_TRANSISTORS,
      creator,
      protocolFee: PROTOCOL_FEE,
      minted: 0n,
      namesTransistors: NEW_TRANSISTORS,
      ...mined.stored,
    };
  }
  return putMined(
    transaction,
    {
      gasUsed: CREATE_GAS_USED,
      logs: [cpuCreatedLog(X_LAYER.factory, quote.terms, creator)],
    },
    mined,
  );
}

/** Mines mintTransactionFrom(quote) as `mined` describes; the wallet's balance grows from MINED_BLOCK on. */
function mineMint(
  quote: MintQuote,
  mined: Mined & { added?: bigint } = {},
): Hex {
  const transaction = mintTransactionFrom(quote);
  const id = BigInt(quote.id);
  if ((mined.status ?? "0x1") === "0x1") {
    chain.mintedInBlock = {
      key: balanceKey(quote.transistors, quote.from, id),
      amount: mined.added ?? quote.amount,
    };
  }
  return putMined(
    transaction,
    {
      gasUsed: MINT_GAS_USED,
      logs: [
        transferLog(quote.transistors, quote.from, id, quote.amount),
        mintedLog(
          quote.transistors,
          quote.from,
          id,
          quote.amount,
          transaction.value,
        ),
      ],
    },
    mined,
  );
}

function quoteGateQuest(
  terms: Partial<ProcessorTerms> = {},
): Promise<CreateProcessorQuote> {
  return quoteCreateProcessor({
    ...GATEQUEST,
    ...terms,
    from: WALLET,
    rpcUrls: RPC_URLS,
  });
}

function quoteMint(
  options: { transistors?: Address; id?: 0 | 1; amount?: bigint } = {},
): Promise<MintQuote> {
  return quoteMintTransistors({
    transistors: options.transistors ?? CPU_TRANSISTORS,
    id: options.id ?? 0,
    amount: options.amount ?? 2n,
    from: WALLET,
    rpcUrls: RPC_URLS,
  });
}

function failedChecks(
  confirmation: ProcessorConfirmation | MintConfirmation,
): string[] {
  return "checks" in confirmation
    ? confirmation.checks
        .filter((check) => check.outcome === "fail")
        .map((check) => check.id)
    : [];
}

function detailOf(
  confirmation: ProcessorConfirmation | MintConfirmation,
  id: string,
): string | undefined {
  return "checks" in confirmation
    ? confirmation.checks.find((check) => check.id === id)?.detail
    : undefined;
}

function shortHash(hash: Hex): string {
  return `${hash.slice(0, 10)}…${hash.slice(-6)}`;
}

function short(address: Address): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

/** A block as the check copy prints it: 73,686,418. */
function grouped(block: bigint): string {
  return block.toLocaleString("en-US");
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

describe("checkProcessorTerms", () => {
  it("accepts GateQuest's terms", () => {
    // #given / #when / #then
    expect(checkProcessorTerms(GATEQUEST)).toEqual([]);
  });

  it.each([
    ["name", ""],
    ["name", "   "],
    ["symbol", ""],
  ] as const)("asks for a %s when it is %j", (field, value) => {
    // #given / #when
    const issues = checkProcessorTerms({ ...GATEQUEST, [field]: value });
    // #then
    expect(issues).toEqual([
      { field, message: `Give the processor a ${field}.` },
    ]);
  });

  it.each([
    ["TapeOut Lab", "TapeOut"],
    ["my tapeout", "TapeOut"],
    ["Tape-Out Works", "TapeOut"],
    ["X Layer Circuits", "X Layer"],
    ["XLayer", "X Layer"],
    ["x_layer", "X Layer"],
    ["ＯＫＸ Circuits", "OKX"],
    ["okx", "OKX"],
  ])("refuses the name %j, which contains %s", (name, word) => {
    // #given / #when
    const [issue] = checkProcessorTerms({ ...GATEQUEST, name });
    // #then
    expect(issue).toMatchObject({
      field: "name",
      message: expect.stringContaining(`The name contains "${word}".`),
    });
  });

  it("explains why a reserved word is refused, and what to do", () => {
    // #given / #when
    const issues = checkProcessorTerms({ ...GATEQUEST, symbol: "XLAYER" });
    // #then
    expect(issues).toEqual([
      {
        field: "symbol",
        message:
          'The symbol contains "X Layer". X Layer\'s terms forbid using its brands without written approval, so choose a symbol without it.',
      },
    ]);
  });

  it("lets the story name TapeOut and X Layer in plain text", () => {
    // #given / #when / #then
    expect(
      checkProcessorTerms({
        ...GATEQUEST,
        story: "Circuits published with TapeOut on X Layer.",
      }),
    ).toEqual([]);
  });

  it("refuses a name with a control character, which the curated registry would refuse too", () => {
    // #given / #when
    const issues = checkProcessorTerms({ ...GATEQUEST, name: "Gate\nQuest" });
    // #then
    expect(issues).toEqual([
      {
        field: "name",
        message:
          "The name contains a control character, such as a line break. Remove it.",
      },
    ]);
  });

  it("refuses a name longer than 100 characters", () => {
    // #given / #when
    const issues = checkProcessorTerms({ ...GATEQUEST, name: "G".repeat(101) });
    // #then
    expect(issues).toEqual([
      {
        field: "name",
        message: "The name is 101 characters long. Keep it to 100 or fewer.",
      },
    ]);
  });

  it("accepts a story of exactly 280 characters, counting an emoji as one", () => {
    // #given
    const story = `${"a".repeat(MAX_STORY_LENGTH - 1)}🔌`;
    // #when / #then
    expect(checkProcessorTerms({ ...GATEQUEST, story })).toEqual([]);
  });

  it("refuses a story of 281 characters", () => {
    // #given / #when
    const issues = checkProcessorTerms({
      ...GATEQUEST,
      story: "a".repeat(MAX_STORY_LENGTH + 1),
    });
    // #then
    expect(issues).toEqual([
      {
        field: "story",
        message: "The story is 281 characters long. Keep it to 280 or fewer.",
      },
    ]);
  });

  it("asks for a supply cap of at least 10,000, saying the listing rule behind it is not verified", () => {
    // #given / #when
    const issues = checkProcessorTerms({ ...GATEQUEST, supplyCap: 9_999n });
    // #then
    expect(issues).toEqual([
      {
        field: "supplyCap",
        message:
          "The supply cap is 9,999, below 10,000. TapeOut's app reportedly lists a processor only once its supply cap is at least 10,000, a rule read from TapeOut's client code and not verified, so GateQuest asks for at least that.",
      },
    ]);
  });

  it("accepts a supply cap of exactly 10,000", () => {
    // #given / #when / #then
    expect(
      checkProcessorTerms({ ...GATEQUEST, supplyCap: MIN_LISTED_SUPPLY_CAP }),
    ).toEqual([]);
  });

  it("accepts a smaller supply cap when the caller lowers the minimum", () => {
    // #given / #when / #then
    expect(
      checkProcessorTerms(
        { ...GATEQUEST, supplyCap: 1_000n },
        { minSupplyCap: 1_000n },
      ),
    ).toEqual([]);
  });

  it.each([
    ["supplyCap", -1n, "The supply cap can't be negative."],
    ["mintPrice", -1n, "The mint price can't be negative."],
    [
      "mintPrice",
      2n ** 256n,
      "The mint price is larger than createCPU can take, which is 2^256 - 1.",
    ],
  ] as const)("refuses a %s of %s", (field, value, message) => {
    // #given / #when
    const issues = checkProcessorTerms(
      { ...GATEQUEST, [field]: value },
      { minSupplyCap: 0n },
    );
    // #then
    expect(issues).toEqual([{ field, message }]);
  });

  it("refuses a supply cap given as a number instead of a bigint", () => {
    // #given
    const terms = JSON.parse(
      JSON.stringify({ ...GATEQUEST, supplyCap: 10_000, mintPrice: "0" }),
    );
    // #when / #then
    expect(() => checkProcessorTerms(terms)).toThrow(RangeError);
  });
});

describe("quoteCreateProcessor for GateQuest's processor", () => {
  it("is ready to sign, with nothing blocking it", async () => {
    // #given / #when
    const quote = await quoteGateQuest();
    // #then
    expect({ ready: quote.ready, blockers: quote.blockers }).toEqual({
      ready: true,
      blockers: [],
    });
  });

  it("reads chain 196, the block, the factory and its live deployFee", async () => {
    // #given / #when
    const quote = await quoteGateQuest();
    // #then
    expect(quote).toMatchObject({
      chainId: 196,
      network: "x-layer",
      blockNumber: BLOCK,
      factory: X_LAYER.factory,
      from: WALLET,
      terms: GATEQUEST,
      issues: [],
      deployFee: DEPLOY_FEE,
    });
  });

  it("predicts the processor and transistors contract createCPU will make, from a dry run", async () => {
    // #given / #when
    const quote = await quoteGateQuest();
    // #then
    expect({
      predicted: quote.predicted,
      dryRunError: quote.dryRunError,
    }).toEqual({
      predicted: { circuits: NEW_CIRCUITS, transistors: NEW_TRANSISTORS },
      dryRunError: null,
    });
  });

  it("dry-runs and estimates the exact createCPU from the wallet, carrying deployFee, with a balance override", async () => {
    // #given
    const call = {
      from: WALLET,
      to: X_LAYER.factory,
      data: encodeFunctionData({
        abi: factoryAbi,
        functionName: "createCPU",
        args: [
          GATEQUEST.name,
          GATEQUEST.symbol,
          GATEQUEST.story,
          GATEQUEST.supplyCap,
          GATEQUEST.mintPrice,
        ],
      }),
      value: numberToHex(DEPLOY_FEE),
    };
    const override = {
      [WALLET]: { balance: numberToHex(DEPLOY_FEE + DRY_RUN_HEADROOM) },
    };
    // #when
    await quoteGateQuest();
    // #then
    expect({
      dryRun: chain
        .callsTo(X_LAYER.factory)
        .filter(
          (request) =>
            isCall(request.params[0]) && request.params[0].from === WALLET,
        )
        .map((request) => request.params),
      estimate: chain.requestsFor("eth_estimateGas").map((r) => r.params),
    }).toEqual({
      dryRun: [[call, "latest", override]],
      estimate: [[call, "latest", override]],
    });
  });

  it("adds 20% to the gas estimate, rounding up, and estimates the cost at the quoted gas price", async () => {
    // #given / #when
    const quote = await quoteGateQuest();
    // #then
    expect({
      gasLimit: quote.gasLimit,
      gasPrice: quote.gasPrice,
      maxCostWei: quote.maxCostWei,
    }).toEqual({
      gasLimit: CREATE_GAS_LIMIT,
      gasPrice: GAS_PRICE,
      maxCostWei: DEPLOY_FEE + CREATE_GAS_LIMIT * GAS_PRICE,
    });
  });

  it("finds every implementation equal to its pin", async () => {
    // #given / #when
    const quote = await quoteGateQuest();
    // #then
    expect(quote.implementation).toEqual({
      ok: true,
      expected: PINNED_IMPLEMENTATIONS,
      actual: PINNED_IMPLEMENTATIONS,
    });
  });

  it("notes the unverified listing rule, and that the new processor needs a first mint", async () => {
    // #given / #when
    const quote = await quoteGateQuest();
    // #then
    expect(quote.notes).toEqual([
      "TapeOut's app reportedly lists an X Layer processor only once its supply cap is at least 10,000 and at least 1 transistor has been minted on it, a rule read from TapeOut's client code that GateQuest has not verified. Mint at least 1 transistor on the new processor once it exists.",
    ]);
  });

  it("freezes the quote it returns, terms included", async () => {
    // #given / #when
    const quote = await quoteGateQuest();
    // #then
    expect({
      quote: Object.isFrozen(quote),
      terms: Object.isFrozen(quote.terms),
      blockers: Object.isFrozen(quote.blockers),
    }).toEqual({ quote: true, terms: true, blockers: true });
  });

  it("marks a quote taken through a local fork as the fork's", async () => {
    // #given / #when
    const quote = await quoteCreateProcessor({
      ...GATEQUEST,
      from: WALLET,
      rpcUrls: FORK_URLS,
      allowLocalFork: true,
    });
    // #then
    expect(quote.network).toBe("local-fork");
  });
});

describe("quoteCreateProcessor blockers", () => {
  it("blocks terms GateQuest refuses, still dry-running the call", async () => {
    // #given / #when
    const quote = await quoteGateQuest({ name: "OKX Circuits" });
    // #then
    expect({
      ready: quote.ready,
      blockers: quote.blockers,
      predicted: quote.predicted !== null,
    }).toEqual({
      ready: false,
      blockers: [
        "The name contains \"OKX\". X Layer's terms forbid using its affiliates' brands, such as OKX, without written approval, so choose a name without it.",
      ],
      predicted: true,
    });
  });

  it("does not dry-run terms createCPU could not even take", async () => {
    // #given / #when
    const quote = await quoteGateQuest({ mintPrice: -1n });
    // #then
    expect({
      blockers: quote.blockers,
      predicted: quote.predicted,
      gasLimit: quote.gasLimit,
      dryRuns: chain.requestsFor("eth_estimateGas").length,
    }).toEqual({
      blockers: ["The mint price can't be negative."],
      predicted: null,
      gasLimit: null,
      dryRuns: 0,
    });
  });

  it("blocks a dry run that reverts, in the factory's words", async () => {
    // #given a factory whose deployFee rose after it was read
    chain.callError = reverted("deploy fee");
    // #when
    const quote = await quoteGateQuest();
    // #then
    expect({
      blockers: quote.blockers,
      dryRunError: quote.dryRunError?.code,
    }).toEqual({
      blockers: [
        "A dry run of creating this processor on X Layer failed: Creating a processor takes at least the factory's deployFee. Read the fee again and retry.",
      ],
      dryRunError: "DEPLOY_FEE",
    });
  });

  it("blocks a processor whose gas X Layer cannot estimate though the dry run passed", async () => {
    // #given
    chain.estimateError = reverted("estimate refused");
    // #when
    const quote = await quoteGateQuest();
    // #then
    expect({
      blockers: quote.blockers,
      gasLimit: quote.gasLimit,
      maxCostWei: quote.maxCostWei,
    }).toEqual({
      blockers: [
        "X Layer could not estimate the gas for creating this processor: Something went wrong talking to X Layer. The local simulator still works; retry.",
      ],
      gasLimit: null,
      maxCostWei: null,
    });
  });

  it("blocks creating a processor once TapeOut's implementations changed, using nothing read from them", async () => {
    // #given
    chain.transistorsImplementation = STRANGER;
    // #when
    const quote = await quoteGateQuest({ symbol: "" });
    // #then
    expect({
      blockers: quote.blockers,
      deployFee: quote.deployFee,
      predicted: quote.predicted,
      gasLimit: quote.gasLimit,
    }).toEqual({
      blockers: [
        `TapeOut's contracts on X Layer have changed since GateQuest reviewed them: the transistors implementation is ${STRANGER}, not ${PINNED_IMPLEMENTATIONS.transistorsImplementation}. Creating a processor stays off until the new code has been reviewed.`,
        "Give the processor a symbol.",
      ],
      deployFee: null,
      predicted: null,
      gasLimit: null,
    });
  });
});

describe("quoteCreateProcessor failures", () => {
  it("rejects when no RPC answers, instead of quoting from partial reads", async () => {
    // #given
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed");
    });
    // #when
    const error = await rejection(quoteGateQuest());
    // #then
    expect(error).toMatchObject({ code: "RPC_UNAVAILABLE" });
  });

  it("rejects with ABORTED when the caller cancels it", async () => {
    // #given / #when
    const error = await rejection(
      quoteCreateProcessor({
        ...GATEQUEST,
        from: WALLET,
        rpcUrls: RPC_URLS,
        signal: AbortSignal.abort(),
      }),
    );
    // #then
    expect(error).toMatchObject({ code: "ABORTED" });
  });

  it("refuses a local endpoint unless allowLocalFork is set", async () => {
    // #given / #when
    const error = await rejection(
      quoteCreateProcessor({ ...GATEQUEST, from: WALLET, rpcUrls: FORK_URLS }),
    );
    // #then
    expect(error).toBeInstanceOf(RangeError);
  });

  it("rejects a wallet address that is not 20 bytes of hex", async () => {
    // #given / #when
    const error = await rejection(
      quoteCreateProcessor({ ...GATEQUEST, from: "0x1234", rpcUrls: RPC_URLS }),
    );
    // #then
    expect(error).toBeInstanceOf(RangeError);
  });
});

describe("createProcessorTransaction", () => {
  it("builds createCPU to the factory from the quoted wallet, with exactly deployFee and the padded gas limit", async () => {
    // #given
    const quote = await quoteGateQuest();
    // #when
    const transaction = createProcessorTransaction(quote);
    // #then
    expect(transaction).toEqual({
      chainId: 196,
      from: WALLET,
      to: X_LAYER.factory,
      data: encodeFunctionData({
        abi: factoryAbi,
        functionName: "createCPU",
        args: [
          GATEQUEST.name,
          GATEQUEST.symbol,
          GATEQUEST.story,
          GATEQUEST.supplyCap,
          GATEQUEST.mintPrice,
        ],
      }),
      value: DEPLOY_FEE,
      gas: CREATE_GAS_LIMIT,
    });
  });

  it("refuses a quote that is not ready, naming what blocks it", async () => {
    // #given
    const blocked = await quoteGateQuest({ supplyCap: 100n });
    // #when / #then
    expect(() => createProcessorTransaction(blocked)).toThrow(
      /not ready to create: The supply cap is 100, below 10,000/,
    );
  });

  it("refuses a copy of a ready quote with other terms", async () => {
    // #given
    const quote = await quoteGateQuest();
    // #when / #then
    expect(() =>
      createProcessorTransaction({
        ...quote,
        terms: { ...quote.terms, name: "TapeOut" },
      }),
    ).toThrow(/exactly as quoteCreateProcessor returned it/);
  });

  it("refuses a quote older than QUOTE_MAX_AGE_MS", async () => {
    // #given a ready quote, and a clock QUOTE_MAX_AGE_MS + 1 ms later
    const quote = await quoteGateQuest();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(quote.issuedAt + QUOTE_MAX_AGE_MS + 1);
    // #when / #then
    expect(() => createProcessorTransaction(quote)).toThrow(
      /Quote again right before sending/,
    );
  });
});

describe("confirmCreateProcessor", () => {
  async function confirm(
    mined: Mined & { stored?: Partial<FakeProcessor> | null } = {},
  ): Promise<ProcessorConfirmation> {
    const quote = await quoteGateQuest();
    const txHash = mineCreate(quote, mined);
    return confirmCreateProcessor({ txHash, quote, rpcUrls: RPC_URLS });
  }

  it("verifies a processor whose event, registration, code and terms match the quote", async () => {
    // #given / #when
    const confirmation = await confirm();
    // #then
    expect({
      status: confirmation.status,
      checks:
        "checks" in confirmation
          ? confirmation.checks.map(({ id, outcome }) => [id, outcome])
          : [],
    }).toEqual({
      status: "PROCESSOR_VERIFIED",
      checks: [
        ["transaction", "pass"],
        ["implementation", "pass"],
        ["event", "pass"],
        ["registration", "pass"],
        ["code", "pass"],
        ["terms", "pass"],
      ],
    });
  });

  it("reports both new contracts, the creator, the block, the gas and the total paid", async () => {
    // #given / #when
    const confirmation = await confirm();
    // #then
    expect(confirmation).toMatchObject({
      network: "x-layer",
      blockNumber: MINED_BLOCK,
      circuits: NEW_CIRCUITS,
      transistors: NEW_TRANSISTORS,
      creator: WALLET,
      gasUsed: CREATE_GAS_USED,
      effectiveGasPrice: GAS_PRICE,
      feePaidWei: DEPLOY_FEE + CREATE_GAS_USED * GAS_PRICE,
      creditedWei: 0n,
    });
  });

  it("says what each check compared", async () => {
    // #given / #when
    const confirmation = await confirm();
    // #then
    expect(
      ["transaction", "event", "registration", "code", "terms"].map((id) =>
        detailOf(confirmation, id),
      ),
    ).toEqual([
      `${short(WALLET)} sent the quoted createCPU call to the TapeOut factory with the quoted deploy fee, 0.0066 OKB.`,
      `The TapeOut factory emitted CPUCreated for processor ${short(NEW_CIRCUITS)} with transistors ${short(NEW_TRANSISTORS)}, created by ${short(WALLET)} as "GateQuest" with a supply of 10,000 at 0 OKB each.`,
      `At block ${grouped(MINED_BLOCK)}, the TapeOut factory lists ${short(NEW_CIRCUITS)} as a processor, and it and transistors ${short(NEW_TRANSISTORS)} name each other.`,
      `At block ${grouped(MINED_BLOCK)}, processor ${short(NEW_CIRCUITS)} and transistors ${short(NEW_TRANSISTORS)} run the proxy code GateQuest reviewed.`,
      `At block ${grouped(MINED_BLOCK)}, the processor reads back as "GateQuest" (GQ), created by ${short(WALLET)}, with a supply cap of 10,000, a mint price of 0 OKB and the quoted story.`,
    ]);
  });

  it("reads the new processor back at the receipt's block", async () => {
    // #given / #when
    await confirm();
    // #then
    const reads = [
      ...chain.callsTo(NEW_CIRCUITS),
      ...chain.callsTo(NEW_TRANSISTORS),
      ...chain
        .requestsFor("eth_getCode")
        .filter(
          (request) =>
            request.params[0] === NEW_CIRCUITS ||
            request.params[0] === NEW_TRANSISTORS,
        ),
    ];
    expect({
      reads: reads.length,
      blocks: [...new Set(reads.map((request) => request.params[1]))],
    }).toEqual({ reads: 10, blocks: [numberToHex(MINED_BLOCK)] });
  });

  it("reports what the factory credited back when deployFee dropped before the transaction ran", async () => {
    // #given a factory that lowered deployFee by 0.001 OKB between the quote and the block
    chain.creditedInBlock = 10n ** 15n;
    // #when
    const confirmation = await confirm();
    // #then
    expect({
      status: confirmation.status,
      creditedWei: "creditedWei" in confirmation && confirmation.creditedWei,
      detail: detailOf(confirmation, "transaction"),
    }).toEqual({
      status: "PROCESSOR_VERIFIED",
      creditedWei: 10n ** 15n,
      detail: `${short(WALLET)} sent the quoted createCPU call to the TapeOut factory with the quoted deploy fee, 0.0066 OKB. The deploy fee had dropped by then, so the factory credited 0.001 OKB of it back to the wallet, which the factory's withdraw function pays out.`,
    });
  });

  it("takes the processor from the factory's own logs and ignores a look-alike's", async () => {
    // #given a look-alike that emits a CPUCreated for another processor in the same transaction
    const quote = await quoteGateQuest();
    const txHash = mineCreate(quote, {
      logs: [
        cpuCreatedLog(LOOKALIKE, GATEQUEST, WALLET, STRANGER, STRANGER),
        cpuCreatedLog(X_LAYER.factory, GATEQUEST, WALLET),
      ],
    });
    // #when
    const confirmation = await confirmCreateProcessor({
      txHash,
      quote,
      rpcUrls: RPC_URLS,
    });
    // #then
    expect({
      status: confirmation.status,
      circuits: "circuits" in confirmation && confirmation.circuits,
    }).toEqual({ status: "PROCESSOR_VERIFIED", circuits: NEW_CIRCUITS });
  });

  it("fails a creation whose only CPUCreated comes from a look-alike", async () => {
    // #given / #when
    const confirmation = await confirm({
      logs: [cpuCreatedLog(LOOKALIKE, GATEQUEST, WALLET)],
      stored: null,
    });
    // #then
    expect(confirmation).toMatchObject({
      status: "PROCESSOR_FAILED",
      circuits: null,
      reverted: false,
      reason:
        "The transaction went through, but the TapeOut factory created no processor in it, so it is not the processor creation this quote prepared.",
    });
  });

  it("leaves it unverified when the factory does not list the new processor", async () => {
    // #given a CPUCreated naming a contract the factory never registered
    const quote = await quoteGateQuest();
    const txHash = mineCreate(quote, {
      logs: [
        cpuCreatedLog(
          X_LAYER.factory,
          GATEQUEST,
          WALLET,
          STRANGER,
          NEW_TRANSISTORS,
        ),
      ],
    });
    // #when
    const confirmation = await confirmCreateProcessor({
      txHash,
      quote,
      rpcUrls: RPC_URLS,
    });
    // #then
    expect({
      status: confirmation.status,
      failed: failedChecks(confirmation),
    }).toEqual({
      status: "PROCESSOR_UNVERIFIED",
      failed: ["registration", "code", "terms"],
    });
  });

  it("leaves it unverified when the processor names another transistors contract", async () => {
    // #given / #when
    const confirmation = await confirm({
      stored: { namesTransistors: STRANGER },
    });
    // #then
    expect(detailOf(confirmation, "registration")).toBe(
      `At block ${grouped(MINED_BLOCK)}, the processor names transistors ${STRANGER}, not ${NEW_TRANSISTORS}.`,
    );
  });

  it("leaves it unverified when a new contract's code is not the reviewed proxy", async () => {
    // #given
    chain.codes.set(lower(NEW_TRANSISTORS), OTHER_CODE);
    // #when
    const confirmation = await confirm();
    // #then
    expect({
      status: confirmation.status,
      code: detailOf(confirmation, "code"),
    }).toEqual({
      status: "PROCESSOR_UNVERIFIED",
      code: `At block ${grouped(MINED_BLOCK)}, the new contracts are not the proxies GateQuest reviewed: transistors ${NEW_TRANSISTORS} has code hash ${keccak256(OTHER_CODE)}, not ${PINNED_TRANSISTORS_PROXY_CODE_HASH}.`,
    });
  });

  it("leaves it unverified when the terms read back differ from the quoted ones", async () => {
    // #given
    const confirmation = await confirm({
      stored: { symbol: "GQX", supplyCap: 1n, story: "Another story." },
    });
    // #then
    expect(detailOf(confirmation, "terms")).toBe(
      `At block ${grouped(MINED_BLOCK)}, the processor does not read back as quoted: its symbol reads back as "GQX", not "GQ"; its supply cap reads back as 1, not 10,000; its story does not read back as the quoted one.`,
    );
  });

  it("leaves it unverified when another wallet sent the quoted call", async () => {
    // #given / #when
    const confirmation = await confirm({ from: STRANGER });
    // #then
    expect({
      status: confirmation.status,
      failed: failedChecks(confirmation),
    }).toEqual({
      status: "PROCESSOR_UNVERIFIED",
      failed: ["transaction", "event", "terms"],
    });
  });

  it("leaves it unverified when the factory reports two processors in one transaction", async () => {
    // #given
    const confirmation = await confirm({
      logs: [
        cpuCreatedLog(X_LAYER.factory, GATEQUEST, WALLET),
        cpuCreatedLog(X_LAYER.factory, GATEQUEST, WALLET, STRANGER, STRANGER),
      ],
    });
    // #then
    expect(detailOf(confirmation, "event")).toBe(
      "The factory's CPUCreated event does not match the quote: the factory emitted 2 CPUCreated events where one was expected.",
    );
  });

  it("leaves it unverified when a beacon moved between the quote and the receipt", async () => {
    // #given
    const quote = await quoteGateQuest();
    chain.circuitsImplementation = STRANGER;
    const txHash = mineCreate(quote);
    // #when
    const confirmation = await confirmCreateProcessor({
      txHash,
      quote,
      rpcUrls: RPC_URLS,
    });
    // #then
    expect({
      status: confirmation.status,
      failed: failedChecks(confirmation),
    }).toEqual({ status: "PROCESSOR_UNVERIFIED", failed: ["implementation"] });
  });

  it("says a processor the RPC node does not show yet is not visible yet", async () => {
    // #given an RPC node one block behind the receipt
    const quote = await quoteGateQuest();
    const txHash = mineCreate(quote);
    chain.headBlock = MINED_BLOCK - 1n;
    // #when
    const confirmation = await confirmCreateProcessor({
      txHash,
      quote,
      rpcUrls: RPC_URLS,
    });
    // #then
    expect(detailOf(confirmation, "code")).toBe(
      `The new contracts' code is not visible on the RPC node at block ${grouped(MINED_BLOCK)} yet. Check again in a moment.`,
    );
  });

  it("explains a reverted createCPU by replaying it", async () => {
    // #given a factory whose deployFee rose above the quoted one before the transaction ran
    const quote = await quoteGateQuest();
    chain.deployFee = DEPLOY_FEE + 1n;
    const txHash = mineCreate(quote, { status: "0x0", logs: [] });
    // #when
    const confirmation = await confirmCreateProcessor({
      txHash,
      quote,
      rpcUrls: RPC_URLS,
    });
    // #then
    expect(confirmation).toMatchObject({
      status: "PROCESSOR_FAILED",
      reverted: true,
      reason:
        "Creating the processor reverted, so no processor was created and its value stayed in the wallet; only gas was spent. Creating a processor takes at least the factory's deployFee. Read the fee again and retry.",
      error: { code: "DEPLOY_FEE" },
      feePaidWei: CREATE_GAS_USED * GAS_PRICE,
    });
  });

  it("reports PENDING when no receipt arrives in time, saying it must not be sent again", async () => {
    // #given
    const quote = await quoteGateQuest();
    const txHash = keccak256(toHex("never mined"));
    // #when
    const confirmation = await confirmCreateProcessor({
      txHash,
      quote,
      rpcUrls: RPC_URLS,
      timeoutMs: 600,
    });
    // #then
    expect(confirmation).toEqual({
      status: "PENDING",
      network: "x-layer",
      txHash,
      reason: `Your processor creation was sent (tx ${shortHash(txHash)}), but X Layer has not mined it within 0.6 s. It may still be mined, or the wallet may have dropped or replaced it: check again, and don't send it a second time.`,
      cause: "not-mined",
    });
  });

  it("refuses to confirm on X Layer a quote taken through a local fork", async () => {
    // #given
    const quote = await quoteCreateProcessor({
      ...GATEQUEST,
      from: WALLET,
      rpcUrls: FORK_URLS,
      allowLocalFork: true,
    });
    // #when
    const error = await rejection(
      confirmCreateProcessor({
        txHash: keccak256(toHex("fork quote")),
        quote,
        rpcUrls: RPC_URLS,
      }),
    );
    // #then
    expect(error).toBeInstanceOf(RangeError);
  });

  it("rejects a quote that was not ready, since no transaction can have come from it", async () => {
    // #given
    const blocked = await quoteGateQuest({ name: "" });
    // #when
    const error = await rejection(
      confirmCreateProcessor({
        txHash: keccak256(toHex("blocked")),
        quote: blocked,
        rpcUrls: RPC_URLS,
      }),
    );
    // #then
    expect(error).toBeInstanceOf(RangeError);
  });
});

describe("quoteMintTransistors", () => {
  it("is ready to sign for transistors left on a registered processor", async () => {
    // #given / #when
    const quote = await quoteMint();
    // #then
    expect({ ready: quote.ready, blockers: quote.blockers }).toEqual({
      ready: true,
      blockers: [],
    });
  });

  it("prices the mint as amount × mintPrice plus the flat protocol fee, read live", async () => {
    // #given / #when
    const quote = await quoteMint({ amount: 2n });
    // #then
    expect(quote).toMatchObject({
      cpu: CPU,
      registered: true,
      paired: true,
      transistorsCodeHash: PINNED_TRANSISTORS_PROXY_CODE_HASH,
      cpuName: "Policy Processor",
      mintPrice: MINT_PRICE,
      protocolFee: PROTOCOL_FEE,
      supplyCap: 100_000n,
      minted: 71_100n,
      held: 0n,
      value: 2n * MINT_PRICE + PROTOCOL_FEE,
      gasLimit: MINT_GAS_LIMIT,
      maxCostWei: 2n * MINT_PRICE + PROTOCOL_FEE + MINT_GAS_LIMIT * GAS_PRICE,
    });
  });

  it("dry-runs the exact mint from the wallet with a balance override", async () => {
    // #given
    const value = 2n * MINT_PRICE + PROTOCOL_FEE;
    // #when
    await quoteMint();
    // #then
    expect(
      chain
        .callsTo(CPU_TRANSISTORS)
        .filter(
          (request) =>
            isCall(request.params[0]) && request.params[0].from === WALLET,
        )
        .map((request) => request.params),
    ).toEqual([
      [
        {
          from: WALLET,
          to: CPU_TRANSISTORS,
          data: encodeFunctionData({
            abi: transistorsAbi,
            functionName: "mint",
            args: [0n, 2n],
          }),
          value: numberToHex(value),
        },
        "latest",
        { [WALLET]: { balance: numberToHex(value + DRY_RUN_HEADROOM) } },
      ],
    ]);
  });

  it("blocks a contract whose code is not the reviewed transistors proxy, reading nothing else from it", async () => {
    // #given
    chain.codes.set(lower(CPU_TRANSISTORS), OTHER_CODE);
    // #when
    const quote = await quoteMint();
    // #then
    expect({
      blockers: quote.blockers,
      reads: chain.callsTo(CPU_TRANSISTORS).length,
    }).toEqual({
      blockers: [
        `${short(CPU_TRANSISTORS)} is not a TapeOut transistors contract: its code is not the proxy GateQuest reviewed (code hash ${keccak256(OTHER_CODE)}, not ${PINNED_TRANSISTORS_PROXY_CODE_HASH}), so GateQuest won't send a mint to it.`,
      ],
      reads: 0,
    });
  });

  it("blocks a copy of the proxy whose processor the factory never registered", async () => {
    // #given / #when
    const quote = await quoteMint({ transistors: STRAY_TRANSISTORS });
    // #then
    expect({ registered: quote.registered, blockers: quote.blockers }).toEqual({
      registered: false,
      blockers: [
        `${short(STRAY_TRANSISTORS)} says it belongs to processor ${short(STRAY_CPU)}, which the TapeOut factory has not registered, so GateQuest won't send a mint to it.`,
      ],
    });
  });

  it("blocks a copy of the proxy that a registered processor does not name as its own", async () => {
    // #given / #when
    const quote = await quoteMint({ transistors: COPY_TRANSISTORS });
    // #then
    expect({
      paired: quote.paired,
      blockers: quote.blockers,
      value: quote.value,
    }).toEqual({
      paired: false,
      blockers: [
        `${short(COPY_TRANSISTORS)} is not the transistors contract of processor ${short(CPU)}, which names ${short(CPU_TRANSISTORS)}, so GateQuest won't send a mint to it.`,
      ],
      value: null,
    });
  });

  it("blocks a mint past the supply cap once, without repeating the dry run's revert", async () => {
    // #given 28,900 transistors left
    // #when
    const quote = await quoteMint({ amount: 30_000n });
    // #then
    expect({
      blockers: quote.blockers,
      dryRunError: quote.dryRunError?.code,
    }).toEqual({
      blockers: [
        `Processor ${short(CPU)} has 28,900 transistors left to mint, fewer than the 30,000 asked for.`,
      ],
      dryRunError: "SUPPLY_CAP",
    });
  });

  it("blocks a mint on a sold-out processor", async () => {
    // #given
    const processor = chain.processors.get(lower(CPU));
    if (processor) processor.minted = processor.supplyCap;
    // #when
    const quote = await quoteMint({ amount: 1n });
    // #then
    expect(quote.blockers).toEqual([
      `All 100,000 transistors of processor ${short(CPU)} have been minted, so none can be minted there.`,
    ]);
  });

  it("blocks minting once TapeOut's implementations changed", async () => {
    // #given
    chain.circuitsImplementation = STRANGER;
    // #when
    const quote = await quoteMint();
    // #then
    expect({ blockers: quote.blockers, value: quote.value }).toEqual({
      blockers: [
        `TapeOut's contracts on X Layer have changed since GateQuest reviewed them: the circuits implementation is ${STRANGER}, not ${PINNED_IMPLEMENTATIONS.circuitsImplementation}. Minting stays off until the new code has been reviewed.`,
      ],
      value: null,
    });
  });

  it.each([
    { what: "an id that is neither NAND nor LATCH", id: 2, amount: 1n },
    { what: "no transistors at all", id: 0, amount: 0n },
  ])("refuses $what before reading anything", async ({ id, amount }) => {
    // #given
    const options = JSON.parse(
      JSON.stringify({ transistors: CPU_TRANSISTORS, id, from: WALLET }),
    );
    // #when
    const error = await rejection(
      quoteMintTransistors({ ...options, amount, rpcUrls: RPC_URLS }),
    );
    // #then
    expect({
      error: error instanceof RangeError,
      requests: chain.requests.length,
    }).toEqual({ error: true, requests: 0 });
  });
});

describe("mintTransactionFrom", () => {
  it("builds the mint to the transistors contract with exactly the quoted value", async () => {
    // #given
    const quote = await quoteMint({ id: 1, amount: 3n });
    // #when
    const transaction = mintTransactionFrom(quote);
    // #then
    expect(transaction).toEqual({
      chainId: 196,
      from: WALLET,
      to: CPU_TRANSISTORS,
      data: encodeFunctionData({
        abi: transistorsAbi,
        functionName: "mint",
        args: [1n, 3n],
      }),
      value: 3n * MINT_PRICE + PROTOCOL_FEE,
      gas: MINT_GAS_LIMIT,
    });
  });

  it("refuses a quote that is not ready", async () => {
    // #given
    const blocked = await quoteMint({ transistors: COPY_TRANSISTORS });
    // #when / #then
    expect(() => mintTransactionFrom(blocked)).toThrow(/not ready to sign/);
  });

  it("refuses a quote older than QUOTE_MAX_AGE_MS", async () => {
    // #given
    const quote = await quoteMint();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(quote.issuedAt + QUOTE_MAX_AGE_MS + 1);
    // #when / #then
    expect(() => mintTransactionFrom(quote)).toThrow(
      /Quote again right before sending/,
    );
  });
});

describe("confirmMint", () => {
  async function confirm(
    mined: Mined & { added?: bigint } = {},
  ): Promise<MintConfirmation> {
    chain.hold(CPU_TRANSISTORS, WALLET, 0n, 5n);
    const quote = await quoteMint();
    const txHash = mineMint(quote, mined);
    return confirmMint({ txHash, quote, rpcUrls: RPC_URLS });
  }

  it("verifies a mint whose events and balance match the quote", async () => {
    // #given / #when
    const confirmation = await confirm();
    // #then
    expect({
      status: confirmation.status,
      checks:
        "checks" in confirmation
          ? confirmation.checks.map(({ id, outcome }) => [id, outcome])
          : [],
      balance: "balance" in confirmation && confirmation.balance,
    }).toEqual({
      status: "MINT_VERIFIED",
      checks: [
        ["transaction", "pass"],
        ["implementation", "pass"],
        ["events", "pass"],
        ["balance", "pass"],
      ],
      balance: 7n,
    });
  });

  it("reports what the wallet paid: the value and the gas", async () => {
    // #given / #when
    const confirmation = await confirm();
    // #then
    expect(confirmation).toMatchObject({
      feePaidWei: 2n * MINT_PRICE + PROTOCOL_FEE + MINT_GAS_USED * GAS_PRICE,
      gasUsed: MINT_GAS_USED,
      blockNumber: MINED_BLOCK,
    });
  });

  it("compares the balance at the receipt's block with the block before", async () => {
    // #given / #when
    const confirmation = await confirm();
    // #then
    expect(detailOf(confirmation, "balance")).toBe(
      `At block ${grouped(MINED_BLOCK)}, ${short(WALLET)} holds 7 NAND transistors on this processor, 2 more than the block before.`,
    );
  });

  it("leaves it unverified when the balance grew by another amount", async () => {
    // #given / #when
    const confirmation = await confirm({ added: 1n });
    // #then
    expect({
      status: confirmation.status,
      failed: failedChecks(confirmation),
    }).toEqual({ status: "MINT_UNVERIFIED", failed: ["balance"] });
  });

  it("leaves it unverified when Minted reports another payment", async () => {
    // #given
    const logs = [
      transferLog(CPU_TRANSISTORS, WALLET, 0n, 2n),
      mintedLog(CPU_TRANSISTORS, WALLET, 0n, 2n, 1n),
    ];
    // #when
    const confirmation = await confirm({ logs });
    // #then
    expect(failedChecks(confirmation)).toEqual(["events"]);
  });

  it("fails a mint whose only Minted comes from another contract", async () => {
    // #given / #when
    const confirmation = await confirm({
      logs: [mintedLog(STRANGER, WALLET, 0n, 2n, 1n)],
    });
    // #then
    expect(confirmation).toMatchObject({
      status: "MINT_FAILED",
      reverted: false,
      reason: `The transaction went through, but transistors contract ${short(CPU_TRANSISTORS)} minted nothing in it, so it is not the mint this quote prepared.`,
    });
  });

  it("explains a reverted mint by replaying it", async () => {
    // #given a processor that sold out between the quote and the block
    chain.hold(CPU_TRANSISTORS, WALLET, 0n, 5n);
    const quote = await quoteMint();
    const processor = chain.processors.get(lower(CPU));
    if (processor) processor.minted = processor.supplyCap;
    const txHash = mineMint(quote, { status: "0x0", logs: [] });
    // #when
    const confirmation = await confirmMint({
      txHash,
      quote,
      rpcUrls: RPC_URLS,
    });
    // #then
    expect(confirmation).toMatchObject({
      status: "MINT_FAILED",
      reverted: true,
      reason:
        "The mint reverted, so no transistors were minted and its value stayed in the wallet; only gas was spent. This processor has fewer transistors left to mint than were asked for. Mint fewer, or mint on another processor.",
      error: { code: "SUPPLY_CAP" },
    });
  });

  it("reports PENDING when no receipt arrives in time", async () => {
    // #given
    const quote = await quoteMint();
    const txHash = keccak256(toHex("never mined"));
    // #when
    const confirmation = await confirmMint({
      txHash,
      quote,
      rpcUrls: RPC_URLS,
      timeoutMs: 600,
    });
    // #then
    expect(confirmation).toMatchObject({
      status: "PENDING",
      reason: expect.stringContaining(
        `Your mint was sent (tx ${shortHash(txHash)}), but X Layer has not mined it`,
      ),
    });
  });
});

describe.skipIf(process.env.LIVE_RPC !== "1")(
  "live X Layer (LIVE_RPC=1)",
  () => {
    /** KHG, CPU #182: 0.001 OKB per transistor and nothing minted on 2026-10-20. */
    const KHG_TRANSISTORS: Address =
      "0x5974ACF935d3D1D26728be44Fa99DAF87720A9f7";
    /** OnlyTestXLayer, CPU #0, whose 100,000 transistors were all minted by 2026-10-18. */
    const CPU0_TRANSISTORS: Address =
      "0xbe0eeE424C49d44592e4D498740F5B031Ef8e26D";

    beforeEach(() => {
      vi.unstubAllGlobals();
    });

    it("quotes GateQuest's processor as ready for an address with no key, using read methods only", async () => {
      // #given the official X Layer RPC, and a wallet that exists only as a hash
      const rpcUrl = X_LAYER.rpcUrls[0];
      // #when
      const quote = await quoteCreateProcessor({
        ...GATEQUEST,
        from: WALLET,
        rpcUrls: [rpcUrl],
      });
      // #then
      console.info(
        `[live] createCPU quote at block ${quote.blockNumber} on ${rpcUrl}: deployFee ${quote.deployFee}, predicted ${quote.predicted?.circuits}, gas limit ${quote.gasLimit}, gas price ${quote.gasPrice}, estimated cost ${quote.maxCostWei} wei`,
      );
      expect({
        ready: quote.ready,
        blockers: quote.blockers,
        implementation: quote.implementation.ok,
        predicted: quote.predicted !== null,
      }).toEqual({
        ready: true,
        blockers: [],
        implementation: true,
        predicted: true,
      });
    }, 60_000);

    it("quotes a mint on a registered processor with supply left as ready, at its live price", async () => {
      // #given / #when
      const quote = await quoteMintTransistors({
        transistors: KHG_TRANSISTORS,
        id: 0,
        amount: 1n,
        from: WALLET,
        rpcUrls: [X_LAYER.rpcUrls[0]],
      });
      // #then
      console.info(
        `[live] mint quote at block ${quote.blockNumber}: value ${quote.value}, gas limit ${quote.gasLimit}`,
      );
      expect({
        ready: quote.ready,
        paired: quote.paired,
        value:
          quote.mintPrice !== null && quote.protocolFee !== null
            ? quote.value === quote.mintPrice + quote.protocolFee
            : false,
      }).toEqual({ ready: true, paired: true, value: true });
    }, 60_000);

    it("blocks a mint on CPU #0, whose transistors are all minted", async () => {
      // #given / #when
      const quote = await quoteMintTransistors({
        transistors: CPU0_TRANSISTORS,
        id: 0,
        amount: 1n,
        from: WALLET,
        rpcUrls: [X_LAYER.rpcUrls[0]],
      });
      // #then
      expect({
        blockers: quote.blockers,
        dryRunError: quote.dryRunError?.code,
      }).toEqual({
        blockers: [
          "All 100,000 transistors of processor 0x839b…574e have been minted, so none can be minted there.",
        ],
        dryRunError: "SUPPLY_CAP",
      });
    }, 60_000);
  },
);
