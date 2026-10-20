/**
 * Publishing a circuit with TapeOut on X Layer, in three steps that never sign or send anything:
 * quoteTapeout reads and simulates everything a tape-out depends on, tapeoutTransaction turns a ready
 * quote into the exact transaction for the user's wallet, and confirmTapeout waits for that
 * transaction and reads the circuit back before anyone calls it published.
 */
import {
  bytesToHex,
  type DecodeEventLogReturnType,
  decodeEventLog,
  decodeFunctionResult,
  encodeFunctionData,
  getAddress,
  hexToBytes,
  isAddress,
  keccak256,
  numberToHex,
  zeroAddress,
} from "viem";
import { circuitsAbi, transistorsAbi, X_LAYER } from "./chain";
import {
  type ChainSession,
  type CircuitClosure,
  createChainSession,
  DEFAULT_RPC_TIMEOUT_MS,
  decodeResult,
  quantity,
  type TapeoutReader,
} from "./client";
import { encodeNetlist } from "./codec";
import {
  type ChainErrorCode,
  type ChainErrorExplanation,
  explainChainError,
  TapeoutChainError,
} from "./errors";
import { indexToBits } from "./packing";
import {
  beaconAbi,
  EIP1967_IMPLEMENTATION_SLOT,
  type ImplementationPins,
  PINNED_IMPLEMENTATIONS,
  PINNED_PROCESSOR_CODE_HASH,
  TAPEOUT_BEACONS,
} from "./pins";
import { refKey, refLabel } from "./ref-key";
import { isHexData, pause } from "./rpc";
import type {
  Address,
  Bit,
  ChainEvaluation,
  ChainNetwork,
  CircuitInfo,
  CircuitRef,
  CircuitResolver,
  Element,
  Hex,
  Netlist,
  NetlistIssue,
  RefElement,
} from "./types";
import { checkNetlistBytes } from "./well-formed";

/** Token ids on a transistors contract: the NAND() and LATCH() constants of the pinned implementation. */
const NAND_TOKEN_ID = 0n;
const LATCH_TOKEN_ID = 1n;

/**
 * What a simulated tape-out (the dry run, or the replay of a reverted one) credits its sender with
 * on top of the value it carries, through a state override, so it never fails for funds and the
 * wallet's real balance plays no part in it. rpc.xlayer.tech honoured such an override for eth_call
 * and eth_estimateGas on 2026-10-18.
 */
const DRY_RUN_HEADROOM_WEI = 10n ** 18n;

/**
 * Margin added to eth_estimateGas. Unused gas is not charged, but a limit that runs short reverts
 * the tape-out and still costs its gas. The estimate can fall short when state changes between the
 * quote and inclusion (on the fork, a sender's first circuit on a processor cost about 17,100 gas
 * more than a later one), and the node that estimates is not the sequencer that executes (anvil's
 * and rpc.xlayer.tech's estimates of one tape-out differed by 0.3%).
 */
const GAS_MARGIN_PERCENT = 20n;

/**
 * How old a quote tapeoutTransaction still takes. Its dry run, gas estimate and implementation pins
 * describe the block it was read at, and X Layer makes about one block a second, so a quote is
 * taken again right before the wallet prompt rather than kept on screen for minutes.
 */
export const QUOTE_MAX_AGE_MS = 60_000;

/** X Layer makes a block about every second, so the first look for a receipt comes soon. */
const FIRST_POLL_DELAY_MS = 500;
const MAX_POLL_DELAY_MS = 4_000;
/** How long confirmTapeout waits for a receipt by default; calling it again keeps waiting. */
export const DEFAULT_CONFIRM_TIMEOUT_MS = 120_000;

/** Every row is compared on chain for circuits of up to 8 inputs: 256 rows, 8 aggregate3 calls. */
const MAX_VERIFIED_INPUTS = 8;

/** tapeout takes nIn and nOut as uint32. */
const MAX_U32 = 2 ** 32 - 1;
const TX_HASH = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS_MASK = (1n << 160n) - 1n;

/** The OP Stack GasPriceOracle predeploy. It prices the operator fee by the rules of the block it runs at. */
const GAS_PRICE_ORACLE: Address = "0x420000000000000000000000000000000000000F";
/** Isthmus divides the operator fee scalar by 1e6 and Jovian multiplies it by 100, so it is priced by the oracle, not here. */
const gasPriceOracleAbi = [
  {
    type: "function",
    name: "getOperatorFee",
    stateMutability: "view",
    inputs: [{ name: "gasUsed", type: "uint256" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

/**
 * op-geth's and reth's answers to a read pinned to a block they do not have yet, which a node that
 * lags the one that served the receipt gives.
 */
const BLOCK_NOT_SERVED =
  /header not found|unknown block|block not found|block .*(?:out of range|not available)/i;

/** Failures that say nothing about the tape-out itself: no RPC answered, or the caller stopped. */
const TRANSPORT_FAILURES: ReadonlySet<ChainErrorCode> = new Set([
  "RPC_TIMEOUT",
  "RPC_UNAVAILABLE",
  "RPC_ERROR",
  "WRONG_CHAIN",
  "ABORTED",
]);

/** Dry-run reverts that a failing REF or netlist check has already explained to the user. */
const NETLIST_VERDICTS: ReadonlySet<ChainErrorCode> = new Set([
  "NETLIST_REJECTED",
  "REF_PIN_MISMATCH",
  "REF_NOT_CPU",
  "CIRCUIT_NOT_FOUND",
]);

/** Failures to load a REF child that are facts about the child, not about the RPC. */
const CHILD_FAILURES: ReadonlySet<ChainErrorCode> = new Set([
  "CIRCUIT_NOT_FOUND",
  "CLOSURE_TOO_LARGE",
]);

export interface QuoteTapeoutOptions {
  /** Processor (circuits contract) the circuit is taped out on. */
  cpu: Address;
  netlist: Netlist;
  /** The wallet that will sign. The dry run runs as this address, and its transistors are counted. */
  from: Address;
  /** RPC endpoints in order of preference. Defaults to X_LAYER.rpcUrls. */
  rpcUrls?: readonly string[];
  /** Accepts a loopback or private-network endpoint such as an anvil fork; the quote is then marked "local-fork". */
  allowLocalFork?: boolean;
  /** Cancels the reads still in flight; the quote then rejects with ABORTED. */
  signal?: AbortSignal;
}

/** A circuit the netlist uses through REF. */
export interface QuoteChild {
  ref: CircuitRef;
  /** factory.isCPU(ref.cpu). Nothing is read from a processor the factory has not registered. */
  registered: boolean;
  /** The child's circuitInfo; null when it was not read, or could not be. */
  info: CircuitInfo | null;
  /** Every REF to this child declares its input and output counts. False while info is null. */
  pinsMatch: boolean;
  /** Why a child on a registered processor could not be loaded: no such circuit, or too many circuits below it. */
  error: ChainErrorExplanation | null;
}

export interface TransistorCounts {
  nand: bigint;
  latch: bigint;
}

export interface ImplementationCheck {
  /** True when every live value equals its pin. */
  ok: boolean;
  expected: Readonly<ImplementationPins>;
  actual: ImplementationPins;
}

/**
 * Everything checked before a tape-out is signed. A quote is data: it holds no connection, it is
 * frozen, and taking another one is the way to refresh it. When `implementation.ok` is false the
 * quote stops there: TapeOut's contracts run code GateQuest has not reviewed, so nothing read from
 * them is used, every field that comes from them is left empty (false, null or []), and `blockers`
 * holds only that line.
 */
export interface TapeoutQuote {
  chainId: typeof X_LAYER.chainId;
  /** "local-fork" when it was read from a local node such as an anvil fork; never show it as X Layer's. */
  network: ChainNetwork;
  /** When the quote's first read was sent, in milliseconds since the epoch (Date.now()). */
  issuedAt: number;
  /** Latest block when the quote started; every read behind it ran at this block or a later one. */
  blockNumber: bigint;
  cpu: Address;
  /**
   * The processor's name, null when it was not read. Names are free text that anyone can copy, so
   * identify a processor by its address.
   */
  cpuName: string | null;
  /** factory.isCPU(cpu); false when it was not read. Nothing else is read from cpu when this is false. */
  registered: boolean;
  /**
   * keccak256 of cpu's runtime code, which must be PINNED_PROCESSOR_CODE_HASH. Read only from a
   * registered processor, and nothing else is read from one whose code differs. Null when not read.
   */
  processorCodeHash: Hex | null;
  from: Address;
  /** A frozen copy of the netlist that was quoted. */
  netlist: Netlist;
  /** What tapeout receives: encodeNetlist(netlist.elements). */
  bytes: Hex;
  nIn: number;
  nOut: number;
  /** Top-level elements by kind. Each top-level NAND or LATCH burns one transistor; a REF burns none. */
  counts: { nand: number; latch: number; ref: number };
  /** checkNetlistBytes of `bytes`, with every REF child loaded from X Layer; [] when tapeout would accept them. */
  issues: NetlistIssue[];
  /** Each distinct circuit the netlist REFs, in order of first use. */
  children: QuoteChild[];
  /**
   * What circuitInfo will report for the new circuit. Like tapeout, gateCount and nState add the
   * children's own circuitInfo to the top-level gates. Null while a child's circuitInfo is unknown.
   */
  expectedInfo: CircuitInfo | null;
  /** Live TAPEOUT_FEE in wei. The transaction must carry exactly this; any other value reverts. */
  fee: bigint | null;
  transistors: {
    needed: TransistorCounts;
    /** balanceOf(from, NAND / LATCH) on the processor's transistors contract; null when it was not read. */
    held: TransistorCounts | null;
  };
  /** The id the dry run minted. The real one is higher if someone else tapes out on cpu first. */
  predictedCircuitId: bigint | null;
  /** Why the dry run failed; null when it returned an id or did not run. */
  dryRunError: ChainErrorExplanation | null;
  /** eth_estimateGas of the same call, plus GAS_MARGIN_PERCENT. */
  gasLimit: bigint | null;
  /** eth_gasPrice when the quote was taken. */
  gasPrice: bigint;
  /**
   * An estimate, not a bound: fee + gasLimit × gasPrice, what the tape-out costs at most if the
   * wallet pays the quoted gas price. The wallet picks the price it pays and the base fee can rise
   * before inclusion. OP Stack L1 data and operator fees are not included; both were 0 on X Layer
   * on 2026-10-19, and confirmTapeout adds what a receipt reports.
   */
  maxCostWei: bigint | null;
  implementation: ImplementationCheck;
  /** True only when nothing stands in the way; `blockers` is then empty. */
  ready: boolean;
  /** Plain copy for every reason the quote is not ready. */
  blockers: string[];
}

/** A tape-out for the user's wallet to sign and send. GateQuest never signs or sends it. */
export interface TapeoutTransaction {
  chainId: typeof X_LAYER.chainId;
  /** The quoted wallet. A wallet whose selected account differs must not send it. */
  from: Address;
  to: Address;
  data: Hex;
  value: bigint;
  gas: bigint;
}

export interface ConfirmTapeoutOptions {
  /** Hash the wallet returned for tapeoutTransaction(quote). */
  txHash: Hex;
  /** The ready quote the transaction was built from. */
  quote: TapeoutQuote;
  /**
   * Outputs the local preview expects: row i for the inputs whose LSB-first packing is i, as
   * truthTable returns them. Required for a circuit without state of up to 8 inputs, since only
   * comparing every row X Layer evaluates with it makes a tape-out verified. Refused for any other
   * circuit, which is not evaluated on chain.
   */
  expectedTruthTable?: readonly (readonly Bit[])[];
  rpcUrls?: readonly string[];
  /** Accepts a loopback or private-network endpoint; the quote must have been taken through one too. */
  allowLocalFork?: boolean;
  /** How long to wait for a receipt, in milliseconds. A poll still in flight at the deadline is cut off. */
  timeoutMs?: number;
  /** Stops the wait (the result is then PENDING) or the reads after the receipt (they then fail). */
  signal?: AbortSignal;
}

export type ConfirmCheckId =
  | "transaction"
  | "implementation"
  | "events"
  | "netlist"
  | "circuitInfo"
  | "evaluation";

export interface ConfirmCheck {
  id: ConfirmCheckId;
  outcome: "pass" | "fail" | "skipped";
  /** Plain copy: what was compared, and what X Layer returned. */
  detail: string;
}

/**
 * No receipt yet: the transaction was not mined within timeoutMs, no RPC answered, or the caller
 * cancelled. It may still be mined, so the user is told not to send it again.
 */
export interface PendingTapeout {
  status: "PENDING";
  network: ChainNetwork;
  txHash: Hex;
  /** Plain copy: why it is not confirmed yet, and that it must not be sent a second time. */
  reason: string;
}

interface MinedTapeout {
  network: ChainNetwork;
  txHash: Hex;
  blockNumber: bigint;
  gasUsed: bigint;
  effectiveGasPrice: bigint;
  /**
   * What the transaction cost its sender in wei: the value it carried when it succeeded (a revert
   * keeps it), gas, and the L1 data and operator fees its receipt reports (both 0 on X Layer when
   * measured on 2026-10-19). Null when the transaction could not be read back, or the operator fee
   * it was charged could not be priced; confirming again fills it in.
   */
  feePaidWei: bigint | null;
}

export interface FailedTapeout extends MinedTapeout {
  status: "PUBLISH_FAILED";
  circuitId: null;
  author: null;
  /** Plain copy: why nothing was published. */
  reason: string;
  /** The revert, classified, when replaying the transaction reproduced it. */
  error: ChainErrorExplanation | null;
}

export interface PublishedTapeout extends MinedTapeout {
  /**
   * PUBLISHED_VERIFIED: every check passed, and every row X Layer evaluated matched the expected
   * truth table.
   * PUBLISHED_STORED: no check failed, so the circuit is stored as quoted, but its rows were not
   * compared on chain (it keeps state, or has more than 8 inputs); the skipped evaluation check
   * says why. It is never shown as verified.
   * PUBLISHED_UNVERIFIED: a check failed. When a read failed, confirming again can verify it.
   */
  status: "PUBLISHED_VERIFIED" | "PUBLISHED_STORED" | "PUBLISHED_UNVERIFIED";
  circuitId: bigint;
  author: Address;
  checks: ConfirmCheck[];
  /** Every row evaluated on chain after the publish; empty when the evaluation was skipped or failed. */
  evaluations: ChainEvaluation[];
}

export type TapeoutConfirmation =
  | PendingTapeout
  | FailedTapeout
  | PublishedTapeout;

type QuoteFacts = Omit<TapeoutQuote, "ready" | "blockers">;

/** The fields of a quote that do not depend on reading TapeOut's contracts. */
type QuoteBasics = Pick<
  QuoteFacts,
  | "chainId"
  | "network"
  | "issuedAt"
  | "blockNumber"
  | "cpu"
  | "from"
  | "netlist"
  | "bytes"
  | "nIn"
  | "nOut"
  | "counts"
  | "gasPrice"
  | "implementation"
>;

type Simulation =
  | { ok: true; value: bigint }
  | { ok: false; error: ChainErrorExplanation };

type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };

interface ProcessorReads {
  codeHash: Hex;
  /** Read only when codeHash is PINNED_PROCESSOR_CODE_HASH. */
  details: {
    name: string;
    fee: bigint;
    held: TransistorCounts;
    dryRun: Simulation;
    estimate: Simulation;
  } | null;
}

/** Quotes quoteTapeout produced. tapeoutTransaction takes no other object, a copy included. */
const issuedQuotes = new WeakSet<TapeoutQuote>();

/**
 * Reads and simulates everything a tape-out of `netlist` on `cpu` by `from` depends on, and says
 * whether it is ready to sign. Chain facts that block a publish become `blockers`; a read that no
 * RPC answers rejects with a TapeoutChainError instead, since the quote would be incomplete.
 */
export async function quoteTapeout(
  options: QuoteTapeoutOptions,
): Promise<TapeoutQuote> {
  const cpu = checksummed(options.cpu, "cpu");
  const from = checksummed(options.from, "from");
  const netlist = deepFreeze(structuredClone(options.netlist));
  const { nIn, nOut } = netlist;
  assertU32(nIn, "nIn");
  assertU32(nOut, "nOut");
  const bytes = bytesToHex(encodeNetlist(netlist.elements));
  const session = createChainSession({
    rpcUrls: options.rpcUrls,
    allowLocalFork: options.allowLocalFork,
    signal: options.signal,
  });

  const issuedAt = Date.now();
  const blockNumber = await session.reader.getBlockNumber();
  const registration = session.reader.isRegisteredCpu(cpu);
  // Settled, so that when the pins differ, reads that broke under the new code cannot hide that.
  const [pins, gasPrice, registered, processor, loaded] =
    await Promise.allSettled([
      readPins(session.request, "latest"),
      session
        .request("eth_gasPrice", [])
        .then((price) => quantity(price, "eth_gasPrice")),
      registration,
      registration.then((isCpu) =>
        isCpu
          ? readProcessor(session, cpu, from, tapeoutCalldata(bytes, nIn, nOut))
          : null,
      ),
      loadChildren(session.reader, netlist.elements),
    ]);
  const actual = settledValue(pins);
  const basics: QuoteBasics = {
    chainId: X_LAYER.chainId,
    network: session.network,
    issuedAt,
    blockNumber,
    cpu,
    from,
    netlist,
    bytes,
    nIn,
    nOut,
    counts: countElements(netlist.elements),
    gasPrice: settledValue(gasPrice),
    implementation: {
      ok: pinDifferences(actual).length === 0,
      expected: PINNED_IMPLEMENTATIONS,
      actual,
    },
  };
  if (!basics.implementation.ok) {
    return issue(unreadQuote(basics));
  }
  const children = settledValue(loaded);
  const reads = settledValue(processor);
  const details = reads?.details ?? null;
  const fee = details?.fee ?? null;
  const estimate = details?.estimate;
  const gasLimit = estimate?.ok ? withMargin(estimate.value) : null;
  const facts: QuoteFacts = {
    ...basics,
    cpuName: details?.name ?? null,
    registered: settledValue(registered),
    processorCodeHash: reads?.codeHash ?? null,
    issues: checkNetlistBytes(hexToBytes(bytes), nIn, nOut, children.resolve),
    children: children.children,
    expectedInfo: expectedCircuitInfo(netlist, children.children),
    fee,
    transistors: {
      needed: transistorsNeeded(basics.counts),
      held: details?.held ?? null,
    },
    predictedCircuitId: details?.dryRun.ok ? details.dryRun.value : null,
    dryRunError:
      details !== null && !details.dryRun.ok ? details.dryRun.error : null,
    gasLimit,
    maxCostWei:
      fee !== null && gasLimit !== null
        ? fee + gasLimit * basics.gasPrice
        : null,
  };
  const blockers = quoteBlockers(
    facts,
    estimate && !estimate.ok ? estimate.error : null,
  );
  return issue({ ...facts, ready: blockers.length === 0, blockers });
}

/**
 * The transaction a ready quote describes, for the quoted wallet to send. Throws RangeError for a
 * quote that is not ready, is older than QUOTE_MAX_AGE_MS, or is not one quoteTapeout returned.
 */
export function tapeoutTransaction(quote: TapeoutQuote): TapeoutTransaction {
  if (!issuedQuotes.has(quote)) {
    throw new RangeError(
      "tapeoutTransaction takes a quote exactly as quoteTapeout returned it. Quote again instead of building or changing one.",
    );
  }
  if (!quote.ready || quote.fee === null || quote.gasLimit === null) {
    throw new RangeError(
      `This tape-out is not ready to sign: ${quote.blockers.join(" ")}`,
    );
  }
  const age = Date.now() - quote.issuedAt;
  if (age > QUOTE_MAX_AGE_MS) {
    throw new RangeError(
      `This quote is ${Math.round(age / 1_000)} s old, older than ${QUOTE_MAX_AGE_MS / 1_000} s. Quote again right before sending, so the fee, the gas and TapeOut's contracts are checked again.`,
    );
  }
  return Object.freeze({
    chainId: X_LAYER.chainId,
    from: quote.from,
    to: quote.cpu,
    data: tapeoutCalldata(quote.bytes, quote.nIn, quote.nOut),
    value: quote.fee,
    gas: quote.gasLimit,
  });
}

/**
 * Waits for the receipt of `txHash`, then checks what was published against the quote, reading
 * at the receipt's block: the transaction itself, the implementations it ran under, the
 * processor's TapedOut and mint events (logs from any other address are ignored), the netlist and
 * circuitInfo read back, and every row evaluated on chain against expectedTruthTable for a circuit
 * without state of up to 8 inputs. Once a receipt exists it never rejects: a read that fails
 * becomes a failed check. Calling it again re-runs every check, so an UNVERIFIED result caused by
 * a read that failed can still become VERIFIED.
 */
export async function confirmTapeout(
  options: ConfirmTapeoutOptions,
): Promise<TapeoutConfirmation> {
  const { quote, signal, txHash } = options;
  if (!TX_HASH.test(txHash)) {
    throw new RangeError(
      `txHash must be a 32-byte 0x-prefixed hex hash, got "${txHash}"`,
    );
  }
  if (!quote.ready || quote.fee === null || quote.expectedInfo === null) {
    throw new RangeError(
      "confirmTapeout needs the ready quote the transaction was built from",
    );
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_CONFIRM_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError(
      `timeoutMs must be a positive number of milliseconds, got ${timeoutMs}`,
    );
  }
  const expected = expectation(
    quote,
    quote.fee,
    quote.expectedInfo,
    options.expectedTruthTable,
  );
  const session = createChainSession({
    rpcUrls: options.rpcUrls,
    allowLocalFork: options.allowLocalFork,
    signal,
  });
  if (session.network !== quote.network) {
    throw new RangeError(
      `The quote was taken through ${placeOf(quote.network)}, but these RPC endpoints are ${placeOf(session.network)}'s; confirm it where it was quoted.`,
    );
  }

  const waited = await waitForReceipt(session, txHash, timeoutMs, signal);
  if (!("receipt" in waited)) {
    return {
      status: "PENDING",
      network: session.network,
      txHash,
      reason: waited.reason,
    };
  }
  return confirmMined(session, expected, txHash, waited.receipt);
}

// ------------------------------------------------------------------------------------- quote reads

/**
 * The code hash of a registered processor, and when it is TapeOut's processor proxy, its name, fee
 * and the wallet's transistors there, and the dry run and gas estimate there.
 */
async function readProcessor(
  { reader, request }: ChainSession,
  cpu: Address,
  from: Address,
  data: Hex,
): Promise<ProcessorReads> {
  const codeHash = await readCodeHash(request, cpu, "latest");
  if (!sameHex(codeHash, PINNED_PROCESSOR_CODE_HASH)) {
    return { codeHash, details: null };
  }
  const [name, fee, transistors] = await Promise.all([
    callView(
      request,
      cpu,
      encodeFunctionData({ abi: circuitsAbi, functionName: "name" }),
      "name",
      (result) =>
        decodeFunctionResult({
          abi: circuitsAbi,
          functionName: "name",
          data: result,
        }),
    ),
    reader.getTapeoutFee(cpu),
    callView(
      request,
      cpu,
      encodeFunctionData({ abi: circuitsAbi, functionName: "transistors" }),
      "transistors",
      (result) =>
        decodeFunctionResult({
          abi: circuitsAbi,
          functionName: "transistors",
          data: result,
        }),
    ),
  ]);
  const call = { from, to: cpu, data, value: numberToHex(fee) };
  const overrides = {
    [from]: { balance: numberToHex(fee + DRY_RUN_HEADROOM_WEI) },
  };
  const [nand, latch, dryRun, estimate] = await Promise.all([
    balanceOf(request, transistors, from, NAND_TOKEN_ID),
    balanceOf(request, transistors, from, LATCH_TOKEN_ID),
    simulate(
      () => request("eth_call", [call, "latest", overrides]),
      (result) =>
        decodeResult("tapeout", () =>
          decodeFunctionResult({
            abi: circuitsAbi,
            functionName: "tapeout",
            data: hexResult(result, "the tapeout dry run"),
          }),
        ),
    ),
    simulate(
      () => request("eth_estimateGas", [call, "latest", overrides]),
      (result) => quantity(result, "eth_estimateGas"),
    ),
  ]);
  return {
    codeHash,
    details: { name, fee, held: { nand, latch }, dryRun, estimate },
  };
}

/** A dry run's outcome: its value, or the chain's verdict when it reverted. No RPC answering still rejects. */
async function simulate(
  send: () => Promise<unknown>,
  read: (result: unknown) => bigint,
): Promise<Simulation> {
  let result: unknown;
  try {
    result = await send();
  } catch (error) {
    if (!isChainVerdict(error)) throw error;
    return { ok: false, error: explainChainError(error) };
  }
  return { ok: true, value: read(result) };
}

function balanceOf(
  request: ChainSession["request"],
  transistors: Address,
  account: Address,
  tokenId: bigint,
): Promise<bigint> {
  return callView(
    request,
    transistors,
    encodeFunctionData({
      abi: transistorsAbi,
      functionName: "balanceOf",
      args: [account, tokenId],
    }),
    "balanceOf",
    (result) =>
      decodeFunctionResult({
        abi: transistorsAbi,
        functionName: "balanceOf",
        data: result,
      }),
  );
}

/**
 * Loads every REF child that sits on a registered processor, with its closure, so the netlist can
 * be checked the way tapeout checks it. A missing child or one too large to load becomes part of
 * the quote; an RPC failure rejects.
 */
async function loadChildren(
  reader: TapeoutReader,
  elements: readonly Element[],
): Promise<{ children: QuoteChild[]; resolve: CircuitResolver }> {
  const loaded = await Promise.all(
    distinctRefs(elements).map((ref) => loadChild(reader, ref, elements)),
  );
  const closures = loaded.flatMap(({ closure }) => (closure ? [closure] : []));
  return {
    children: loaded.map(({ child }) => child),
    resolve: (target) => {
      for (const closure of closures) {
        const circuit = closure.resolve(target);
        if (circuit) return circuit;
      }
      return undefined;
    },
  };
}

async function loadChild(
  reader: TapeoutReader,
  ref: CircuitRef,
  elements: readonly Element[],
): Promise<{ child: QuoteChild; closure?: CircuitClosure }> {
  const unread = { ref, info: null, pinsMatch: false };
  if (!(await reader.isRegisteredCpu(ref.cpu))) {
    return { child: { ...unread, registered: false, error: null } };
  }
  try {
    const closure = await reader.loadClosure(ref);
    // Answered from the reader's cache: loadClosure read the child's circuitInfo.
    const info = await reader.getCircuitInfo(ref);
    const pinsMatch = refsTo(elements, ref).every(
      (element) => element.nIns === info.nIn && element.nOuts === info.nOut,
    );
    return {
      child: { ref, registered: true, info, pinsMatch, error: null },
      closure,
    };
  } catch (error) {
    if (!(error instanceof TapeoutChainError && CHILD_FAILURES.has(error.code)))
      throw error;
    return {
      child: { ...unread, registered: true, error: explainChainError(error) },
    };
  }
}

/** The factory's implementation slot, both beacons' implementation() and the circuits code hash, at `block`. */
async function readPins(
  request: ChainSession["request"],
  block: BlockTag,
): Promise<ImplementationPins> {
  const implementation = (beacon: Address): Promise<Address> =>
    callView(
      request,
      beacon,
      encodeFunctionData({ abi: beaconAbi, functionName: "implementation" }),
      "implementation",
      (result) =>
        decodeFunctionResult({
          abi: beaconAbi,
          functionName: "implementation",
          data: result,
        }),
      block,
    );
  const [slot, circuitsImplementation, transistorsImplementation] =
    await Promise.all([
      request("eth_getStorageAt", [
        X_LAYER.factory,
        EIP1967_IMPLEMENTATION_SLOT,
        block,
      ]),
      implementation(TAPEOUT_BEACONS.circuits),
      implementation(TAPEOUT_BEACONS.transistors),
    ]);
  return {
    factoryImplementation: slotAddress(slot),
    transistorsImplementation,
    circuitsImplementation,
    circuitsCodeHash: await readCodeHash(
      request,
      circuitsImplementation,
      block,
    ),
  };
}

async function readCodeHash(
  request: ChainSession["request"],
  address: Address,
  block: BlockTag,
): Promise<Hex> {
  const code = await request("eth_getCode", [address, block]);
  return keccak256(hexResult(code, "eth_getCode"));
}

/** The address an EIP-1967 slot holds: its low 160 bits, as the proxy reads them. */
function slotAddress(word: unknown): Address {
  const value = quantity(word, "eth_getStorageAt") & ADDRESS_MASK;
  return getAddress(`0x${value.toString(16).padStart(40, "0")}`);
}

function pinDifferences(actual: ImplementationPins): string[] {
  const fields: [keyof ImplementationPins, string][] = [
    ["factoryImplementation", "the factory implementation"],
    ["transistorsImplementation", "the transistors implementation"],
    ["circuitsImplementation", "the circuits implementation"],
    ["circuitsCodeHash", "the circuits code hash"],
  ];
  return fields.flatMap(([field, what]) =>
    sameHex(actual[field], PINNED_IMPLEMENTATIONS[field])
      ? []
      : [`${what} is ${actual[field]}, not ${PINNED_IMPLEMENTATIONS[field]}`],
  );
}

/** The one line of copy for a processor whose code is not TapeOut's processor proxy, or none. */
function processorCodeDifference(
  cpu: Address,
  codeHash: Hex,
): string | undefined {
  return sameHex(codeHash, PINNED_PROCESSOR_CODE_HASH)
    ? undefined
    : `${shortAddress(cpu)} is registered with the TapeOut factory, but its code is not the processor proxy GateQuest reviewed (code hash ${codeHash}, not ${PINNED_PROCESSOR_CODE_HASH})`;
}

// ---------------------------------------------------------------------------------- quote verdict

/** The quote of a deployment whose implementations differ from the pins: only its own fields and that line. */
function unreadQuote(basics: QuoteBasics): TapeoutQuote {
  const facts: QuoteFacts = {
    ...basics,
    cpuName: null,
    registered: false,
    processorCodeHash: null,
    issues: [],
    children: [],
    expectedInfo: null,
    fee: null,
    transistors: { needed: transistorsNeeded(basics.counts), held: null },
    predictedCircuitId: null,
    dryRunError: null,
    gasLimit: null,
    maxCostWei: null,
  };
  return {
    ...facts,
    ready: false,
    blockers: [implementationBlocker(basics)],
  };
}

function implementationBlocker(basics: QuoteBasics): string {
  return `TapeOut's contracts on ${placeOf(basics.network)} have changed since GateQuest reviewed them: ${pinDifferences(basics.implementation.actual).join("; ")}. Publishing stays off until the new code has been reviewed.`;
}

/**
 * One line of copy per reason the quote is not ready. A REF or netlist issue that a child's own
 * line already explains is not repeated, and neither is a dry-run revert that a local check
 * explains (the dry run fails for the same reason), so each problem is stated once.
 */
function quoteBlockers(
  quote: QuoteFacts,
  estimateError: ChainErrorExplanation | null,
): string[] {
  const place = placeOf(quote.network);
  const blockers: string[] = [];
  if (!quote.registered) {
    blockers.push(
      `${shortAddress(quote.cpu)} is not a TapeOut processor on ${place} (the TapeOut factory has not registered it), so it can't take a tape-out.`,
    );
  }
  const foreignCode =
    quote.processorCodeHash === null
      ? undefined
      : processorCodeDifference(quote.cpu, quote.processorCodeHash);
  if (foreignCode !== undefined) {
    blockers.push(`${foreignCode}, so GateQuest won't send a tape-out to it.`);
  }

  const childLines = new Map<string, string>();
  for (const child of quote.children) {
    const line = childBlocker(child, quote.netlist.elements);
    if (line !== undefined) childLines.set(refKey(child.ref), line);
  }
  const issueLines = quote.issues
    .filter((issue) => !explainedByChild(issue, quote.netlist, childLines))
    .map((issue) => `TapeOut would reject this netlist: ${issue.message}`);
  const netlistLines = [...childLines.values(), ...issueLines];
  blockers.push(...netlistLines);

  const transistorLines = transistorShortfalls(quote);
  blockers.push(...transistorLines);

  const verdict = quote.dryRunError;
  if (verdict !== null) {
    const explained =
      (NETLIST_VERDICTS.has(verdict.code) && netlistLines.length > 0) ||
      (verdict.code === "INSUFFICIENT_TRANSISTORS" &&
        transistorLines.length > 0);
    if (!explained) {
      blockers.push(
        `A dry run of this tape-out on ${place} failed: ${verdict.message}`,
      );
    }
  }
  if (quote.predictedCircuitId !== null && estimateError !== null) {
    blockers.push(
      `${capitalized(place)} could not estimate the gas for this tape-out: ${estimateError.message}`,
    );
  }
  return blockers;
}

function childBlocker(
  child: QuoteChild,
  elements: readonly Element[],
): string | undefined {
  const label = refLabel(child.ref);
  if (!child.registered) {
    return `The REF to ${label} points at a contract the TapeOut factory has not registered as a processor, so tapeout would refuse it.`;
  }
  if (child.error !== null)
    return `${label} could not be checked: ${child.error.message}`;
  const { info } = child;
  if (info === null || child.pinsMatch) return undefined;
  const mismatch = refsTo(elements, child.ref).find(
    (element) => element.nIns !== info.nIn || element.nOuts !== info.nOut,
  );
  if (mismatch === undefined) return undefined;
  return `${label} has ${counted(info.nIn, "input")} and ${counted(info.nOut, "output")}, but the REF to it declares ${counted(mismatch.nIns, "input")} and ${counted(mismatch.nOuts, "output")}.`;
}

/** A REF issue about a child whose own blocker already says what is wrong with it. */
function explainedByChild(
  issue: NetlistIssue,
  netlist: Netlist,
  childLines: ReadonlyMap<string, string>,
): boolean {
  if (issue.code !== "REF: unresolved" && issue.code !== "REF: pin mismatch")
    return false;
  const element =
    issue.element === undefined ? undefined : netlist.elements[issue.element];
  return element?.op === "REF" && childLines.has(refKey(element));
}

function transistorShortfalls(quote: QuoteFacts): string[] {
  const { needed, held } = quote.transistors;
  if (held === null) return [];
  const kinds: [string, bigint, bigint][] = [
    ["NAND", needed.nand, held.nand],
    ["LATCH", needed.latch, held.latch],
  ];
  return kinds.flatMap(([kind, want, have]) =>
    have >= want
      ? []
      : [
          `Taping out this netlist burns ${counted(want, `${kind} transistor`)} from your wallet on processor ${shortAddress(quote.cpu)}, but the wallet holds ${have}. Mint ${want - have} more there first, or build those gates from published circuits through REF, which burn none.`,
        ],
  );
}

/** Freezes a quote and records it as quoteTapeout's own, the only kind tapeoutTransaction takes. */
function issue(quote: TapeoutQuote): TapeoutQuote {
  deepFreeze(quote);
  issuedQuotes.add(quote);
  return quote;
}

// ------------------------------------------------------------------------------------ confirmation

/** What a mined tape-out is checked against, taken from a ready quote. */
interface Expectation {
  cpu: Address;
  from: Address;
  bytes: Hex;
  nIn: number;
  nOut: number;
  fee: bigint;
  info: CircuitInfo;
  calldata: Hex;
  /** The rows to compare, or why the circuit is not evaluated on chain. */
  evaluation:
    | { table: readonly (readonly Bit[])[] }
    | { notEvaluatedBecause: string };
}

interface ReceiptLog {
  address: Address;
  topics: Hex[];
  data: Hex;
}

interface MinedReceipt {
  succeeded: boolean;
  blockNumber: bigint;
  gasUsed: bigint;
  effectiveGasPrice: bigint;
  /** OP Stack L1 data fee; anvil's receipts have none. */
  l1Fee: bigint;
  /** The receipt carries a non-zero operatorFeeScalar or operatorFeeConstant, which OP Stack nodes add only then. */
  chargedOperatorFee: boolean;
  logs: ReceiptLog[];
}

interface MinedTransaction {
  from: Address;
  to: Address | null;
  input: Hex;
  value: bigint;
  gas: bigint;
}

interface TapedOutEvent {
  circuitId: bigint;
  author: Address;
  gateCount: number;
  nState: number;
}

interface CircuitEvents {
  tapedOut: TapedOutEvent[];
  /** Transfers from the zero address: circuit NFTs minted. */
  mints: { to: Address; tokenId: bigint }[];
}

type ReceiptWait = { receipt: MinedReceipt } | { reason: string };

type BlockTag = "latest" | Hex;

/** Checks a confirmation's expectedTruthTable against the quote: required when it is used, refused when not. */
function expectation(
  quote: TapeoutQuote,
  fee: bigint,
  info: CircuitInfo,
  table: readonly (readonly Bit[])[] | undefined,
): Expectation {
  const notEvaluatedBecause = whyNotEvaluated(info, quote.nIn);
  if (notEvaluatedBecause === undefined && table === undefined) {
    throw new RangeError(
      `expectedTruthTable is required: a circuit without state of up to ${MAX_VERIFIED_INPUTS} inputs is verified only by comparing every row evaluated on chain with it`,
    );
  }
  if (notEvaluatedBecause !== undefined && table !== undefined) {
    throw new RangeError(
      `expectedTruthTable would not be used: ${notEvaluatedBecause}. Leave it out.`,
    );
  }
  return {
    cpu: quote.cpu,
    from: quote.from,
    bytes: quote.bytes,
    nIn: quote.nIn,
    nOut: quote.nOut,
    fee,
    info,
    calldata: tapeoutCalldata(quote.bytes, quote.nIn, quote.nOut),
    evaluation:
      table === undefined
        ? { notEvaluatedBecause: notEvaluatedBecause ?? "" }
        : { table: checkedTruthTable(table, quote.nIn, quote.nOut) },
  };
}

/** Why a circuit's rows are not compared on chain, or undefined when every one is. */
function whyNotEvaluated(info: CircuitInfo, nIn: number): string | undefined {
  if (info.nState > 0) {
    return "the circuit keeps state, and the processor's eval only runs circuits without LATCHes";
  }
  if (nIn > MAX_VERIFIED_INPUTS) {
    return `the circuit has ${nIn} inputs, and rows are compared on chain only for circuits of up to ${MAX_VERIFIED_INPUTS} inputs`;
  }
  return undefined;
}

/**
 * Polls eth_getTransactionReceipt, waiting longer between polls each time, until a receipt comes
 * back. timeoutMs is a deadline: a poll still in flight when it passes is cancelled. Without a
 * receipt the result is the reason the tape-out is not confirmed yet, never a thrown error, since
 * the transaction has been sent and may still be mined.
 */
async function waitForReceipt(
  { network, request }: ChainSession,
  txHash: Hex,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<ReceiptWait> {
  const expired = AbortSignal.timeout(timeoutMs);
  const stop =
    signal === undefined ? expired : AbortSignal.any([signal, expired]);
  const deadline = Date.now() + timeoutMs;
  const place = placeOf(network);
  const sent = `Your tape-out was sent (tx ${shortHash(txHash)}), but`;
  const cancelled = `${sent} checking on it was cancelled before ${place} answered. It may already be mined: check again, and don't send it a second time.`;
  let delay = FIRST_POLL_DELAY_MS;
  let answered = false;
  for (;;) {
    const poll = await settle(
      request("eth_getTransactionReceipt", [txHash], {
        signal: stop,
        timeoutMs: Math.max(
          1,
          Math.min(deadline - Date.now(), DEFAULT_RPC_TIMEOUT_MS),
        ),
      }).then(parseReceipt),
    );
    if (poll.ok && poll.value !== null) return { receipt: poll.value };
    if (poll.ok) answered = true;
    else if (!(poll.error instanceof TapeoutChainError)) throw poll.error;
    else if (!stop.aborted && !isPollFailure(poll.error)) {
      return {
        reason: `${sent} it can't be confirmed: ${explainChainError(poll.error).message} Check again, and don't send it a second time.`,
      };
    }
    if (signal?.aborted) return { reason: cancelled };
    const left = deadline - Date.now();
    if (left <= 0 || expired.aborted) {
      return {
        reason: answered
          ? `${sent} ${place} has not mined it within ${seconds(timeoutMs)}. It may still be mined, or the wallet may have dropped or replaced it: check again, and don't send it a second time.`
          : `${sent} no ${place} RPC answered, so it can't be confirmed yet. Check again in a moment, and don't send it a second time.`,
      };
    }
    // pause rejects only when stop fires, and the checks above then end the wait.
    await settle(
      pause(Math.min(delay, left), "eth_getTransactionReceipt", stop),
    );
    delay = Math.min(delay * 2, MAX_POLL_DELAY_MS);
  }
}

/** An RPC that did not answer one poll; the next poll may get through. */
function isPollFailure(error: TapeoutChainError): boolean {
  return (
    error.code === "RPC_UNAVAILABLE" ||
    error.code === "RPC_TIMEOUT" ||
    error.code === "RPC_ERROR"
  );
}

/** Everything confirmTapeout checks once a receipt exists. It resolves whatever any read does. */
async function confirmMined(
  session: ChainSession,
  expected: Expectation,
  txHash: Hex,
  receipt: MinedReceipt,
): Promise<FailedTapeout | PublishedTapeout> {
  const [transaction, operatorFee] = await Promise.all([
    settle(
      session
        .request("eth_getTransactionByHash", [txHash])
        .then((value) => parseTransaction(value, txHash)),
    ),
    operatorFeeOf(session, receipt),
  ]);
  const charged =
    operatorFee === null
      ? null
      : receipt.gasUsed * receipt.effectiveGasPrice +
        receipt.l1Fee +
        operatorFee;
  const mined = {
    network: session.network,
    txHash,
    blockNumber: receipt.blockNumber,
    gasUsed: receipt.gasUsed,
    effectiveGasPrice: receipt.effectiveGasPrice,
  };
  const failed = {
    ...mined,
    status: "PUBLISH_FAILED",
    circuitId: null,
    author: null,
  } as const;

  if (!receipt.succeeded) {
    return {
      ...failed,
      feePaidWei: charged,
      ...(await revertVerdict(session, expected, txHash, transaction, receipt)),
    };
  }

  const feePaidWei =
    transaction.ok && charged !== null
      ? transaction.value.value + charged
      : null;
  const events = circuitEvents(receipt.logs, expected.cpu);
  const tapedOut =
    events.tapedOut.find((event) => sameAddress(event.author, expected.from)) ??
    events.tapedOut[0];
  if (tapedOut === undefined) {
    return {
      ...failed,
      feePaidWei,
      reason: `The transaction went through, but it taped out no circuit on processor ${shortAddress(expected.cpu)}, so it is not the tape-out this quote prepared.`,
      error: null,
    };
  }

  const [implementation, readBack] = await Promise.all([
    implementationCheck(session, expected.cpu, receipt.blockNumber),
    readCircuitBack(session, expected, tapedOut.circuitId, receipt.blockNumber),
  ]);
  const checks = [
    transactionCheck(expected, txHash, transaction, placeOf(session.network)),
    implementation,
    eventsCheck(expected, events, tapedOut),
    ...readBack.checks,
  ];
  return {
    ...mined,
    status: publishedStatus(checks),
    circuitId: tapedOut.circuitId,
    author: tapedOut.author,
    feePaidWei,
    checks,
    evaluations: readBack.evaluations,
  };
}

function publishedStatus(
  checks: readonly ConfirmCheck[],
): PublishedTapeout["status"] {
  if (checks.some((check) => check.outcome === "fail")) {
    return "PUBLISHED_UNVERIFIED";
  }
  return checks.some((check) => check.outcome === "skipped")
    ? "PUBLISHED_STORED"
    : "PUBLISHED_VERIFIED";
}

/**
 * The OP Stack operator fee the receipt's sender was charged, priced by the GasPriceOracle at the
 * receipt's block; 0 when the receipt reports none, and null when it could not be priced.
 */
async function operatorFeeOf(
  { request }: ChainSession,
  receipt: MinedReceipt,
): Promise<bigint | null> {
  if (!receipt.chargedOperatorFee) return 0n;
  const fee = await settle(
    callView(
      request,
      GAS_PRICE_ORACLE,
      encodeFunctionData({
        abi: gasPriceOracleAbi,
        functionName: "getOperatorFee",
        args: [receipt.gasUsed],
      }),
      "getOperatorFee",
      (result) =>
        decodeFunctionResult({
          abi: gasPriceOracleAbi,
          functionName: "getOperatorFee",
          data: result,
        }),
      numberToHex(receipt.blockNumber),
    ),
  );
  return fee.ok ? fee.value : null;
}

/** Why a reverted transaction published nothing, starting with whether it is the quoted tape-out at all. */
async function revertVerdict(
  session: ChainSession,
  expected: Expectation,
  txHash: Hex,
  transaction: Settled<MinedTransaction>,
  receipt: MinedReceipt,
): Promise<{ reason: string; error: ChainErrorExplanation | null }> {
  if (!transaction.ok) {
    return {
      reason: `Transaction ${shortHash(txHash)} reverted, so it published nothing. It could not be read back, so whether it was this quote's tape-out, and why it reverted, are not known: ${readFailure(transaction.error, placeOf(session.network))}`,
      error: null,
    };
  }
  const problems = transactionProblems(expected, transaction.value);
  if (problems.length > 0) {
    return {
      reason: `Transaction ${shortHash(txHash)} is not the tape-out this quote prepared: ${problems.join("; ")}. It reverted, so it published nothing.`,
      error: null,
    };
  }
  return explainRevert(session, transaction.value, receipt);
}

/**
 * Why a mined tape-out reverted. A receipt has no revert reason, so the transaction is replayed
 * with eth_call on the state of the block before, from the same sender with a balance override.
 * A replay that does not revert means the block the transaction landed in changed something it
 * relied on. Running out of gas is read from the receipt instead, since a replay without the
 * transaction's gas limit would not run out.
 */
async function explainRevert(
  { network, request }: ChainSession,
  transaction: MinedTransaction,
  receipt: MinedReceipt,
): Promise<{ reason: string; error: ChainErrorExplanation | null }> {
  const lead =
    "The tape-out reverted, so nothing was published and its value stayed in the wallet; only gas was spent.";
  // An out-of-gas inside the processor's delegatecall leaves the proxy 1/64 of the gas to revert with.
  if (receipt.gasUsed * 64n >= transaction.gas * 63n) {
    return {
      reason: `${lead} It ran out of gas: it used ${receipt.gasUsed} of its ${transaction.gas} gas limit.`,
      error: null,
    };
  }
  const replay = await settle(
    request("eth_call", [
      {
        from: transaction.from,
        to: transaction.to,
        data: transaction.input,
        value: numberToHex(transaction.value),
      },
      numberToHex(receipt.blockNumber - 1n),
      {
        [transaction.from]: {
          balance: numberToHex(transaction.value + DRY_RUN_HEADROOM_WEI),
        },
      },
    ]),
  );
  if (replay.ok) {
    return {
      reason: `${lead} Replayed on the block before, it did not revert, so a transaction earlier in its own block changed something it relied on.`,
      error: null,
    };
  }
  if (isChainVerdict(replay.error)) {
    const explanation = explainChainError(replay.error);
    return { reason: `${lead} ${explanation.message}`, error: explanation };
  }
  const place = placeOf(network);
  return {
    reason:
      replay.error instanceof TapeoutChainError &&
      replay.error.code === "ABORTED"
        ? `${lead} Its cause was not read: the check was cancelled before ${place} answered a replay of it.`
        : `${lead} Its cause could not be read: ${place} did not answer a replay of it.`,
    error: null,
  };
}

/** TapedOut and mint events from `cpu`. Logs from any other address, look-alikes included, are ignored. */
function circuitEvents(
  logs: readonly ReceiptLog[],
  cpu: Address,
): CircuitEvents {
  const events: CircuitEvents = { tapedOut: [], mints: [] };
  for (const log of logs) {
    if (!sameAddress(log.address, cpu)) continue;
    const event = decodeCircuitLog(log);
    if (event?.eventName === "TapedOut") {
      events.tapedOut.push({ ...event.args });
    } else if (
      event?.eventName === "Transfer" &&
      sameAddress(event.args.from, zeroAddress)
    ) {
      events.mints.push({ to: event.args.to, tokenId: event.args.tokenId });
    }
  }
  return events;
}

function decodeCircuitLog(
  log: ReceiptLog,
): DecodeEventLogReturnType<typeof circuitsAbi> | undefined {
  const [signature, ...args] = log.topics;
  if (signature === undefined) return undefined;
  try {
    return decodeEventLog({
      abi: circuitsAbi,
      data: log.data,
      topics: [signature, ...args],
      strict: true,
    });
  } catch {
    // A processor also emits Approval and FeeHeld, which are neither a TapedOut nor a mint.
    return undefined;
  }
}

/** How the mined transaction differs from the quoted tapeout call; [] when it is that call. */
function transactionProblems(
  expected: Expectation,
  transaction: MinedTransaction,
): string[] {
  return [
    sameAddress(transaction.from, expected.from)
      ? undefined
      : `it was sent by ${transaction.from}, not by the quoted wallet ${expected.from}`,
    transaction.to !== null && sameAddress(transaction.to, expected.cpu)
      ? undefined
      : `it was sent to ${transaction.to ?? "no address"}, not to processor ${expected.cpu}`,
    sameHex(transaction.input, expected.calldata)
      ? undefined
      : "its calldata is not the quoted tapeout call",
    transaction.value === expected.fee
      ? undefined
      : `it carried ${transaction.value} wei instead of the quoted TAPEOUT_FEE of ${expected.fee} wei`,
  ].filter((problem) => problem !== undefined);
}

function transactionCheck(
  expected: Expectation,
  txHash: Hex,
  transaction: Settled<MinedTransaction>,
  place: string,
): ConfirmCheck {
  if (!transaction.ok) {
    return {
      id: "transaction",
      outcome: "fail",
      detail: `Transaction ${shortHash(txHash)} could not be read back, so it was not compared with the quote: ${readFailure(transaction.error, place)}`,
    };
  }
  const problems = transactionProblems(expected, transaction.value);
  return problems.length === 0
    ? {
        id: "transaction",
        outcome: "pass",
        detail: `${shortAddress(expected.from)} sent the quoted tapeout call to processor ${shortAddress(expected.cpu)} with exactly TAPEOUT_FEE.`,
      }
    : {
        id: "transaction",
        outcome: "fail",
        detail: `The mined transaction is not the quoted one: ${problems.join("; ")}.`,
      };
}

/**
 * The implementation pins and the processor's code hash at the receipt's block: what the tape-out
 * ran under, which the quote only saw before the wallet signed.
 */
async function implementationCheck(
  { network, request }: ChainSession,
  cpu: Address,
  block: bigint,
): Promise<ConfirmCheck> {
  const tag = numberToHex(block);
  const read = await settle(
    Promise.all([readPins(request, tag), readCodeHash(request, cpu, tag)]),
  );
  if (!read.ok) {
    return {
      id: "implementation",
      outcome: "fail",
      detail: unreadDetail(
        "TapeOut's implementations",
        read.error,
        block,
        placeOf(network),
      ),
    };
  }
  const [pins, codeHash] = read.value;
  const differences = [
    ...pinDifferences(pins),
    processorCodeDifference(cpu, codeHash),
  ].filter((difference) => difference !== undefined);
  return differences.length === 0
    ? {
        id: "implementation",
        outcome: "pass",
        detail: `At block ${block}, TapeOut's factory, both beacons and processor ${shortAddress(cpu)} run the code GateQuest reviewed.`,
      }
    : {
        id: "implementation",
        outcome: "fail",
        detail: `At block ${block}, TapeOut's contracts are not the ones GateQuest reviewed: ${differences.join("; ")}.`,
      };
}

function eventsCheck(
  expected: Expectation,
  events: CircuitEvents,
  tapedOut: TapedOutEvent,
): ConfirmCheck {
  const { circuitId, author } = tapedOut;
  const problems = [
    events.tapedOut.length === 1
      ? undefined
      : `the processor emitted ${events.tapedOut.length} TapedOut events where one was expected`,
    sameAddress(author, expected.from)
      ? undefined
      : `TapedOut names ${author} as the author, not the quoted wallet ${expected.from}`,
    tapedOut.gateCount === expected.info.gateCount &&
    tapedOut.nState === expected.info.nState
      ? undefined
      : `TapedOut reports gateCount ${tapedOut.gateCount} and nState ${tapedOut.nState}, where the quote expected ${expected.info.gateCount} and ${expected.info.nState}`,
    events.mints.some(
      (mint) => mint.tokenId === circuitId && sameAddress(mint.to, author),
    )
      ? undefined
      : `the processor did not mint circuit #${circuitId} to ${author}`,
  ].filter((problem) => problem !== undefined);
  return problems.length === 0
    ? {
        id: "events",
        outcome: "pass",
        detail: `Processor ${shortAddress(expected.cpu)} emitted TapedOut for circuit #${circuitId} (gateCount ${tapedOut.gateCount}, nState ${tapedOut.nState}) and minted it to ${shortAddress(author)}.`,
      }
    : {
        id: "events",
        outcome: "fail",
        detail: `The tape-out's events do not match the quote: ${problems.join("; ")}.`,
      };
}

/**
 * netlist and circuitInfo of the new circuit read back, and its rows evaluated on chain, all at
 * the receipt's block, so a node that has not caught up is told apart from a missing circuit.
 */
async function readCircuitBack(
  { network, reader, request }: ChainSession,
  expected: Expectation,
  circuitId: bigint,
  block: bigint,
): Promise<{ checks: ConfirmCheck[]; evaluations: ChainEvaluation[] }> {
  const place = placeOf(network);
  const ref = { cpu: expected.cpu, id: circuitId };
  const tag = numberToHex(block);
  const { evaluation: plan } = expected;
  const [netlist, info, evaluation] = await Promise.allSettled([
    callView(
      request,
      ref.cpu,
      encodeFunctionData({
        abi: circuitsAbi,
        functionName: "netlist",
        args: [circuitId],
      }),
      "netlist",
      (result) =>
        decodeFunctionResult({
          abi: circuitsAbi,
          functionName: "netlist",
          data: result,
        }),
      tag,
    ),
    callView(
      request,
      ref.cpu,
      encodeFunctionData({
        abi: circuitsAbi,
        functionName: "circuitInfo",
        args: [circuitId],
      }),
      "circuitInfo",
      (result) => {
        const [nIn, nOut, nState, gateCount] = decodeFunctionResult({
          abi: circuitsAbi,
          functionName: "circuitInfo",
          data: result,
        });
        return { nIn, nOut, nState, gateCount };
      },
      tag,
    ),
    "table" in plan
      ? reader.evaluateMany(ref, everyRow(expected.nIn), {
          nOut: expected.nOut,
          blockNumber: block,
        })
      : Promise.resolve([]),
  ]);
  return {
    checks: [
      netlistCheck(netlist, expected, circuitId, block, place),
      circuitInfoCheck(info, expected, circuitId, block, place),
      "table" in plan
        ? evaluationCheck(evaluation, plan.table, circuitId, block, place)
        : {
            id: "evaluation",
            outcome: "skipped",
            detail: `Not evaluated, so not verified: ${plan.notEvaluatedBecause}.`,
          },
    ],
    evaluations: evaluation.status === "fulfilled" ? evaluation.value : [],
  };
}

function netlistCheck(
  result: PromiseSettledResult<Hex>,
  expected: Expectation,
  circuitId: bigint,
  block: bigint,
  place: string,
): ConfirmCheck {
  if (result.status === "rejected") {
    return {
      id: "netlist",
      outcome: "fail",
      detail: unreadDetail(
        `netlist(${circuitId})`,
        result.reason,
        block,
        place,
      ),
    };
  }
  const stored = hexToBytes(result.value);
  const quoted = hexToBytes(expected.bytes);
  const firstDifference = Array.from(
    { length: Math.max(stored.length, quoted.length) },
    (_, offset) => offset,
  ).find((offset) => stored[offset] !== quoted[offset]);
  return firstDifference === undefined
    ? {
        id: "netlist",
        outcome: "pass",
        detail: `netlist(${circuitId}) at block ${block} returned exactly the ${quoted.length} bytes that were quoted.`,
      }
    : {
        id: "netlist",
        outcome: "fail",
        detail: `netlist(${circuitId}) at block ${block} returned ${stored.length} bytes that differ from the ${quoted.length} quoted, first at byte ${firstDifference}.`,
      };
}

function circuitInfoCheck(
  result: PromiseSettledResult<CircuitInfo>,
  expected: Expectation,
  circuitId: bigint,
  block: bigint,
  place: string,
): ConfirmCheck {
  if (result.status === "rejected") {
    return {
      id: "circuitInfo",
      outcome: "fail",
      detail: unreadDetail(
        `circuitInfo(${circuitId})`,
        result.reason,
        block,
        place,
      ),
    };
  }
  const stored = describeInfo(result.value);
  const quoted = describeInfo(expected.info);
  return stored === quoted
    ? {
        id: "circuitInfo",
        outcome: "pass",
        detail: `circuitInfo(${circuitId}) at block ${block} is ${stored}, as quoted.`,
      }
    : {
        id: "circuitInfo",
        outcome: "fail",
        detail: `circuitInfo(${circuitId}) at block ${block} is ${stored}, but the quote expected ${quoted}.`,
      };
}

function evaluationCheck(
  result: PromiseSettledResult<ChainEvaluation[]>,
  table: readonly (readonly Bit[])[],
  circuitId: bigint,
  block: bigint,
  place: string,
): ConfirmCheck {
  if (result.status === "rejected") {
    return {
      id: "evaluation",
      outcome: "fail",
      detail: notVisibleYet(result.reason)
        ? `Circuit #${circuitId} is not visible on the RPC node at block ${block} yet, so it was not evaluated. Check again in a moment.`
        : `Circuit #${circuitId} could not be evaluated on ${place} at block ${block}: ${readFailure(result.reason, place)}`,
    };
  }
  const evaluations = result.value;
  const rows = counted(evaluations.length, "row");
  // Verified means every row was compared, so a short answer can never pass.
  if (evaluations.length !== table.length) {
    return {
      id: "evaluation",
      outcome: "fail",
      detail: `${capitalized(place)} returned ${rows} at block ${block}, where the expected truth table has ${table.length}.`,
    };
  }
  const mismatches = evaluations.flatMap((evaluation, row) =>
    sameBits(evaluation.outputs, table[row])
      ? []
      : [{ evaluation, expected: table[row] ?? [] }],
  );
  const [first] = mismatches;
  if (first === undefined) {
    return {
      id: "evaluation",
      outcome: "pass",
      detail: `${capitalized(place)} evaluated all ${rows} at block ${block}, and every one matches the expected truth table.`,
    };
  }
  return {
    id: "evaluation",
    outcome: "fail",
    detail: `${capitalized(place)}'s outputs at block ${block} differ from the expected truth table in ${counted(mismatches.length, "row")} of ${evaluations.length}; for inputs ${first.evaluation.packedInput} it gave [${first.evaluation.outputs.join(", ")}] where [${first.expected.join(", ")}] was expected.`,
  };
}

/** A check's detail when what it compares could not be read at `block`. */
function unreadDetail(
  subject: string,
  error: unknown,
  block: bigint,
  place: string,
): string {
  return notVisibleYet(error)
    ? `${subject} is not visible on the RPC node at block ${block} yet. Check again in a moment.`
    : `${subject} could not be read at block ${block}: ${readFailure(error, place)}`;
}

/**
 * A read pinned to the receipt's block that came back empty, or that the node refused for not
 * having the block: the node serving the read is behind the one that served the receipt.
 */
function notVisibleYet(error: unknown): boolean {
  return (
    error instanceof TapeoutChainError &&
    (error.code === "CIRCUIT_NOT_FOUND" ||
      (error.code === "RPC_ERROR" && BLOCK_NOT_SERVED.test(error.message)))
  );
}

/** Why a read behind a check failed, in plain copy that ends with what to do. */
function readFailure(error: unknown, place: string): string {
  if (error instanceof TapeoutChainError) {
    switch (error.code) {
      case "ABORTED":
        return "the check was cancelled. Check again.";
      case "RPC_TIMEOUT":
      case "RPC_UNAVAILABLE":
        return `no ${place} RPC answered. Check again in a moment.`;
      case "RPC_ERROR":
        return `the ${place} RPC node answered with an error. Check again in a moment.`;
      default:
        break;
    }
  }
  return explainChainError(error).message;
}

// ------------------------------------------------------------------------------------ RPC parsing

function parseReceipt(value: unknown): MinedReceipt | null {
  if (value === null) return null;
  const what = "eth_getTransactionReceipt";
  const receipt = record(value, what);
  return {
    succeeded: quantity(receipt.status, `${what} status`) === 1n,
    blockNumber: quantity(receipt.blockNumber, `${what} blockNumber`),
    gasUsed: quantity(receipt.gasUsed, `${what} gasUsed`),
    effectiveGasPrice: quantity(
      receipt.effectiveGasPrice,
      `${what} effectiveGasPrice`,
    ),
    l1Fee: optionalQuantity(receipt.l1Fee, `${what} l1Fee`),
    chargedOperatorFee:
      optionalQuantity(receipt.operatorFeeScalar, `${what} operatorFeeScalar`) >
        0n ||
      optionalQuantity(
        receipt.operatorFeeConstant,
        `${what} operatorFeeConstant`,
      ) > 0n,
    logs: receiptLogs(receipt.logs),
  };
}

function optionalQuantity(value: unknown, what: string): bigint {
  return value === undefined || value === null ? 0n : quantity(value, what);
}

function receiptLogs(value: unknown): ReceiptLog[] {
  if (!Array.isArray(value)) {
    throw new TapeoutChainError(
      "RPC_ERROR",
      "eth_getTransactionReceipt returned a receipt without a logs list",
    );
  }
  return value.map((entry): ReceiptLog => {
    const log = record(entry, "a receipt log");
    const { topics } = log;
    if (
      !Array.isArray(topics) ||
      !topics.every(isHexData) ||
      !isHexData(log.data)
    ) {
      throw new TapeoutChainError(
        "RPC_ERROR",
        "eth_getTransactionReceipt returned a log without hex topics and data",
      );
    }
    return {
      address: addressField(log.address, "a receipt log address"),
      topics,
      data: log.data,
    };
  });
}

function parseTransaction(value: unknown, txHash: Hex): MinedTransaction {
  if (value === null) {
    throw new TapeoutChainError(
      "RPC_ERROR",
      `eth_getTransactionByHash knows no transaction ${txHash}, though its receipt exists`,
    );
  }
  const what = "eth_getTransactionByHash";
  const transaction = record(value, what);
  return {
    from: addressField(transaction.from, `${what} from`),
    to:
      transaction.to === null
        ? null
        : addressField(transaction.to, `${what} to`),
    input: hexResult(transaction.input, `${what} input`),
    value: quantity(transaction.value, `${what} value`),
    gas: quantity(transaction.gas, `${what} gas`),
  };
}

function record(value: unknown, what: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new TapeoutChainError(
      "RPC_ERROR",
      `${what} returned ${JSON.stringify(value)}, not an object`,
    );
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function addressField(value: unknown, what: string): Address {
  if (typeof value !== "string" || !isAddress(value, { strict: false })) {
    throw new TapeoutChainError(
      "RPC_ERROR",
      `${what} is ${JSON.stringify(value)}, not an address`,
    );
  }
  return getAddress(value);
}

function hexResult(value: unknown, what: string): Hex {
  if (!isHexData(value)) {
    throw new TapeoutChainError(
      "RPC_ERROR",
      `${what} returned something other than hex bytes`,
    );
  }
  return value;
}

// ---------------------------------------------------------------------------------------- helpers

/** eth_call at `block` (the latest one by default), decoded; `what` names the read in errors. */
async function callView<T>(
  request: ChainSession["request"],
  to: Address,
  data: Hex,
  what: string,
  decode: (result: Hex) => T,
  block: BlockTag = "latest",
): Promise<T> {
  const result = hexResult(
    await request("eth_call", [{ to, data }, block]),
    what,
  );
  return decodeResult(what, () => decode(result));
}

/** A revert or another answer about the call itself, as opposed to an RPC that did not answer. */
function isChainVerdict(error: unknown): error is TapeoutChainError {
  return (
    error instanceof TapeoutChainError && !TRANSPORT_FAILURES.has(error.code)
  );
}

async function settle<T>(promise: Promise<T>): Promise<Settled<T>> {
  try {
    return { ok: true, value: await promise };
  } catch (error) {
    return { ok: false, error };
  }
}

/** The value of a settled read, or its failure thrown again. */
function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

function tapeoutCalldata(bytes: Hex, nIn: number, nOut: number): Hex {
  return encodeFunctionData({
    abi: circuitsAbi,
    functionName: "tapeout",
    args: [bytes, nIn, nOut],
  });
}

function withMargin(estimate: bigint): bigint {
  return estimate + (estimate * GAS_MARGIN_PERCENT + 99n) / 100n;
}

function countElements(elements: readonly Element[]): TapeoutQuote["counts"] {
  const counts = { nand: 0, latch: 0, ref: 0 };
  for (const element of elements) {
    if (element.op === "NAND") counts.nand += 1;
    else if (element.op === "LATCH") counts.latch += 1;
    else counts.ref += 1;
  }
  return counts;
}

function transistorsNeeded(counts: TapeoutQuote["counts"]): TransistorCounts {
  return { nand: BigInt(counts.nand), latch: BigInt(counts.latch) };
}

/** gateCount and nState the way tapeout adds them up: one per top-level gate, plus each REF target's circuitInfo. */
function expectedCircuitInfo(
  netlist: Netlist,
  children: readonly QuoteChild[],
): CircuitInfo | null {
  const infos = new Map(
    children.map((child) => [refKey(child.ref), child.info]),
  );
  let gateCount = 0;
  let nState = 0;
  for (const element of netlist.elements) {
    if (element.op === "REF") {
      const info = infos.get(refKey(element));
      if (!info) return null;
      gateCount += info.gateCount;
      nState += info.nState;
    } else {
      gateCount += 1;
      if (element.op === "LATCH") nState += 1;
    }
  }
  return { nIn: netlist.nIn, nOut: netlist.nOut, nState, gateCount };
}

function distinctRefs(elements: readonly Element[]): CircuitRef[] {
  const refs = new Map<string, CircuitRef>();
  for (const element of elements) {
    if (element.op === "REF" && !refs.has(refKey(element))) {
      refs.set(refKey(element), { cpu: element.cpu, id: element.id });
    }
  }
  return [...refs.values()];
}

function refsTo(elements: readonly Element[], ref: CircuitRef): RefElement[] {
  const key = refKey(ref);
  return elements.filter(
    (element): element is RefElement =>
      element.op === "REF" && refKey(element) === key,
  );
}

function everyRow(nIn: number): Bit[][] {
  return Array.from({ length: 2 ** nIn }, (_, index) =>
    indexToBits(index, nIn),
  );
}

/** The expected truth table, after checking it has one row of nOut bits per input vector. */
function checkedTruthTable(
  table: readonly (readonly Bit[])[],
  nIn: number,
  nOut: number,
): readonly (readonly Bit[])[] {
  if (table.length !== 2 ** nIn) {
    throw new RangeError(
      `expectedTruthTable has ${table.length} rows; a circuit with ${nIn} inputs has ${2 ** nIn}`,
    );
  }
  table.forEach((row, index) => {
    if (row.length !== nOut || !row.every((bit) => bit === 0 || bit === 1)) {
      throw new RangeError(
        `expectedTruthTable row ${index} must hold ${nOut} bits, each 0 or 1`,
      );
    }
  });
  return table;
}

function sameBits(
  actual: readonly Bit[],
  expected: readonly Bit[] | undefined,
): boolean {
  return (
    expected !== undefined &&
    actual.length === expected.length &&
    actual.every((bit, index) => bit === expected[index])
  );
}

function describeInfo(info: CircuitInfo): string {
  return `(nIn ${info.nIn}, nOut ${info.nOut}, nState ${info.nState}, gateCount ${info.gateCount})`;
}

/** Freezes an object and everything reachable from it, so a frozen quote cannot be edited in place. */
function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/** Where a result came from, in copy: X Layer, or a local fork of it. */
function placeOf(network: ChainNetwork): string {
  return network === "local-fork" ? "the local fork of X Layer" : X_LAYER.name;
}

function capitalized(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

function checksummed(address: Address, field: string): Address {
  if (!isAddress(address, { strict: false })) {
    throw new RangeError(
      `${field} must be a 20-byte hex address, got "${address}"`,
    );
  }
  return getAddress(address);
}

function assertU32(value: number, field: string): void {
  if (!Number.isInteger(value) || value < 0 || value > MAX_U32) {
    throw new RangeError(
      `${field} must be an integer from 0 to ${MAX_U32}, got ${value}`,
    );
  }
}

function sameAddress(a: Address, b: Address): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function sameHex(a: Hex, b: Hex): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function shortAddress(address: Address): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

function shortHash(hash: Hex): string {
  return `${hash.slice(0, 10)}…${hash.slice(-6)}`;
}

/** 600 -> "0.6 s", 120000 -> "120 s". */
function seconds(ms: number): string {
  return `${Number((ms / 1_000).toFixed(1))} s`;
}

function counted(count: number | bigint, noun: string): string {
  return `${count} ${noun}${count === 1 || count === 1n ? "" : "s"}`;
}
