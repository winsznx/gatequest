/**
 * Raw JSON-RPC answers about a transaction, parsed: its receipt and the transaction itself, the
 * TapeOut events in the receipt and the call it made. Only what an exact address emitted counts.
 * scripts/pin-seeds.mjs and seed-checks.ts use it; the app never imports it. viem comes from the
 * workspace root's devDependencies, as in tests/e2e.
 */
import { type Address, circuitsAbi, type Hex } from "@gatequest/tapeout";
import {
  BaseError,
  decodeEventLog,
  decodeFunctionData,
  getAbiItem,
  getAddress,
  isAddress,
  parseAbi,
  toEventSelector,
  toFunctionSelector,
  zeroAddress,
} from "viem";
import { sameAddress, sameHex } from "./chain-key";

/**
 * Factory entries @gatequest/tapeout's ABIs leave out, as scripts/chain-spike/abi/factory.json
 * lists them; abi/provenance.json there records how each selector was matched to the live
 * dispatcher. createCPU's selector is 0x47f9b5fd.
 */
export const createCpuAbi = parseAbi([
  "function createCPU(string name, string symbol, string story, uint256 transistorSupply, uint256 mintPrice) payable returns (address transistorsAddr, address circuitsAddr)",
  "event CPUCreated(address indexed circuits, address indexed transistors, address indexed creator, string name, uint256 supply, uint256 mintPrice)",
]);

/**
 * Views that tie a processor's two contracts to each other and to the factory: circuits.factory(),
 * transistors.circuits() and transistors.story(), from the same ABI files.
 */
export const processorWiringAbi = parseAbi([
  "function factory() view returns (address)",
  "function circuits() view returns (address)",
  "function story() view returns (string)",
]);

const CREATE_CPU_SELECTOR = toFunctionSelector(
  getAbiItem({ abi: createCpuAbi, name: "createCPU" }),
);
const TAPEOUT_SELECTOR = toFunctionSelector(
  getAbiItem({ abi: circuitsAbi, name: "tapeout" }),
);
const CPU_CREATED_TOPIC = toEventSelector(
  getAbiItem({ abi: createCpuAbi, name: "CPUCreated" }),
);
const TAPED_OUT_TOPIC = toEventSelector(
  getAbiItem({ abi: circuitsAbi, name: "TapedOut" }),
);
const TRANSFER_TOPIC = toEventSelector(
  getAbiItem({ abi: circuitsAbi, name: "Transfer" }),
);

const QUANTITY = /^0x[0-9a-fA-F]+$/;
const HEX_DATA = /^0x(?:[0-9a-fA-F]{2})*$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;

/** A JSON-RPC answer that is not shaped like the one asked for. */
export class RpcShapeError extends Error {
  override name = "RpcShapeError";
}

export interface ReceiptLog {
  address: Address;
  topics: Hex[];
  data: Hex;
  logIndex: number;
}

export interface SeedReceipt {
  transactionHash: Hex;
  succeeded: boolean;
  blockNumber: number;
  from: Address;
  to: Address | null;
  /** Logs the node still counts, in log order; removed ones are left out. */
  logs: ReceiptLog[];
}

export interface SeedTransaction {
  hash: Hex;
  from: Address;
  to: Address | null;
  input: Hex;
  value: bigint;
}

export interface CpuCreatedEvent {
  circuits: Address;
  transistors: Address;
  creator: Address;
  name: string;
  supply: bigint;
  mintPrice: bigint;
}

export interface CreateCpuCall {
  name: string;
  symbol: string;
  story: string;
  transistorSupply: bigint;
  mintPrice: bigint;
}

export interface TapedOutEvent {
  circuitId: bigint;
  author: Address;
  gateCount: number;
  nState: number;
}

export interface TapeoutCall {
  netlist: Hex;
  nIn: number;
  nOut: number;
}

export function parseReceipt(raw: unknown): SeedReceipt {
  const what = "eth_getTransactionReceipt";
  const receipt = record(raw, what);
  return {
    transactionHash: hash(receipt.transactionHash, `${what} transactionHash`),
    succeeded: quantity(receipt.status, `${what} status`) === 1n,
    blockNumber: blockNumber(receipt.blockNumber, `${what} blockNumber`),
    from: addressField(receipt.from, `${what} from`),
    to: receipt.to === null ? null : addressField(receipt.to, `${what} to`),
    logs: receiptLogs(receipt.logs),
  };
}

export function parseTransaction(raw: unknown): SeedTransaction {
  const what = "eth_getTransactionByHash";
  const transaction = record(raw, what);
  return {
    hash: hash(transaction.hash, `${what} hash`),
    from: addressField(transaction.from, `${what} from`),
    to:
      transaction.to === null
        ? null
        : addressField(transaction.to, `${what} to`),
    input: hexData(transaction.input, `${what} input`),
    value: quantity(transaction.value, `${what} value`),
  };
}

/** CPUCreated events the factory emitted; logs from any other address, look-alikes included, are ignored. */
export function cpuCreatedEvents(
  receipt: SeedReceipt,
  factory: Address,
): CpuCreatedEvent[] {
  return logsFrom(receipt, factory, CPU_CREATED_TOPIC).map(([topic, log]) => {
    const { args } = decodeEventLog({
      abi: createCpuAbi,
      eventName: "CPUCreated",
      topics: [topic, ...log.topics.slice(1)],
      data: log.data,
      strict: true,
    });
    return {
      circuits: getAddress(args.circuits),
      transistors: getAddress(args.transistors),
      creator: getAddress(args.creator),
      name: args.name,
      supply: args.supply,
      mintPrice: args.mintPrice,
    };
  });
}

/** TapedOut events `cpu` emitted; logs from any other address, look-alikes included, are ignored. */
export function tapedOutEvents(
  receipt: SeedReceipt,
  cpu: Address,
): TapedOutEvent[] {
  return logsFrom(receipt, cpu, TAPED_OUT_TOPIC).map(([topic, log]) => {
    const { args } = decodeEventLog({
      abi: circuitsAbi,
      eventName: "TapedOut",
      topics: [topic, ...log.topics.slice(1)],
      data: log.data,
      strict: true,
    });
    return {
      circuitId: args.circuitId,
      author: getAddress(args.author),
      gateCount: args.gateCount,
      nState: args.nState,
    };
  });
}

/** Circuit tokens `cpu` minted: its Transfer events from the zero address. */
export function circuitMints(
  receipt: SeedReceipt,
  cpu: Address,
): { to: Address; tokenId: bigint }[] {
  return logsFrom(receipt, cpu, TRANSFER_TOPIC).flatMap(([topic, log]) => {
    const { args } = decodeEventLog({
      abi: circuitsAbi,
      eventName: "Transfer",
      topics: [topic, ...log.topics.slice(1)],
      data: log.data,
      strict: true,
    });
    return sameAddress(args.from, zeroAddress)
      ? [{ to: getAddress(args.to), tokenId: args.tokenId }]
      : [];
  });
}

/** The arguments of a createCPU call, or null when `input` is not one. */
export function decodeCreateCpuCall(input: Hex): CreateCpuCall | null {
  if (selectorOf(input) !== CREATE_CPU_SELECTOR) return null;
  const decoded = decodeCall(() =>
    decodeFunctionData({ abi: createCpuAbi, data: input }),
  );
  if (decoded === null) return null;
  const [name, symbol, story, transistorSupply, mintPrice] = decoded.args;
  return { name, symbol, story, transistorSupply, mintPrice };
}

/** The arguments of a tapeout call, or null when `input` is not one. */
export function decodeTapeoutCall(input: Hex): TapeoutCall | null {
  if (selectorOf(input) !== TAPEOUT_SELECTOR) return null;
  const decoded = decodeCall(() =>
    decodeFunctionData({ abi: circuitsAbi, data: input }),
  );
  if (decoded?.functionName !== "tapeout") return null;
  const [netlist, nIn, nOut] = decoded.args;
  return { netlist, nIn, nOut };
}

// ------------------------------------------------------------------------------- helpers

function logsFrom(
  receipt: SeedReceipt,
  emitter: Address,
  topic: Hex,
): [Hex, ReceiptLog][] {
  return receipt.logs.flatMap((log): [Hex, ReceiptLog][] => {
    const [first] = log.topics;
    return first !== undefined &&
      sameHex(first, topic) &&
      sameAddress(log.address, emitter)
      ? [[first, log]]
      : [];
  });
}

/** Runs a viem calldata decode, turning its refusal of malformed bytes into null. */
function decodeCall<T>(decode: () => T): T | null {
  try {
    return decode();
  } catch (error) {
    if (!(error instanceof BaseError)) throw error;
    return null;
  }
}

function selectorOf(input: Hex): string {
  return input.slice(0, 10).toLowerCase();
}

function record(value: unknown, what: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new RpcShapeError(
      `${what} returned ${JSON.stringify(value)}, not an object`,
    );
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function quantity(value: unknown, what: string): bigint {
  if (typeof value !== "string" || !QUANTITY.test(value)) {
    throw new RpcShapeError(
      `${what} is ${JSON.stringify(value)}, not a hex quantity`,
    );
  }
  return BigInt(value);
}

function blockNumber(value: unknown, what: string): number {
  const number = quantity(value, what);
  if (number > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RpcShapeError(`${what} ${number} is past any real block`);
  }
  return Number(number);
}

function hash(value: unknown, what: string): Hex {
  if (!matches(value, HASH)) {
    throw new RpcShapeError(
      `${what} is ${JSON.stringify(value)}, not a 32-byte hash`,
    );
  }
  return value;
}

function hexData(value: unknown, what: string): Hex {
  if (!matches(value, HEX_DATA)) {
    throw new RpcShapeError(`${what} is not hex bytes`);
  }
  return value;
}

/** Hex the pattern accepts. Every pattern here starts with 0x. */
function matches(value: unknown, pattern: RegExp): value is Hex {
  return typeof value === "string" && pattern.test(value);
}

function addressField(value: unknown, what: string): Address {
  if (typeof value !== "string" || !isAddress(value, { strict: false })) {
    throw new RpcShapeError(
      `${what} is ${JSON.stringify(value)}, not an address`,
    );
  }
  return getAddress(value);
}

function receiptLogs(value: unknown): ReceiptLog[] {
  if (!Array.isArray(value)) {
    throw new RpcShapeError("eth_getTransactionReceipt has no logs list");
  }
  return value.flatMap((entry): ReceiptLog[] => {
    const log = record(entry, "a receipt log");
    if (log.removed === true) return [];
    if (!Array.isArray(log.topics)) {
      throw new RpcShapeError("a receipt log has no topics list");
    }
    return [
      {
        address: addressField(log.address, "a receipt log's address"),
        topics: log.topics.map((topic) => hash(topic, "a receipt log topic")),
        data: hexData(log.data, "a receipt log's data"),
        logIndex: Number(quantity(log.logIndex, "a receipt log's logIndex")),
      },
    ];
  });
}
