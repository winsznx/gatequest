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
  hexToBytes,
  numberToHex,
  zeroAddress,
} from "viem";
import { circuitsAbi, X_LAYER } from "./chain";
import {
  type ChainSession,
  type CircuitClosure,
  createChainSession,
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
import { PINNED_PROCESSOR_CODE_HASH } from "./pins";
import { refKey, refLabel } from "./ref-key";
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
import {
  assertFreshQuote,
  assertSameNetwork,
  assertTxHash,
  blockWords,
  callView,
  capitalized,
  checksummed,
  confirmTimeout,
  counted,
  DRY_RUN_HEADROOM_WEI,
  deepFreeze,
  feePaid,
  hexResult,
  type ImplementationCheck,
  LATCH_TOKEN_ID,
  type MinedReceipt,
  type MinedTransaction,
  NAND_TOKEN_ID,
  notVisibleYet,
  okbWords,
  type PendingCause,
  pinCheck,
  pinDifferences,
  pinsChangedBlocker,
  placeOf,
  quotedCallProblems,
  type ReceiptLog,
  readCodeHash,
  readFailure,
  readMined,
  readPins,
  revertVerdict,
  type Settled,
  type Simulation,
  sameAddress,
  sameHex,
  settle,
  settledValue,
  shortAddress,
  shortHash,
  simulate,
  transistorBalance,
  unreadDetail,
  type WalletTransaction,
  waitForReceipt,
  withMargin,
} from "./write-path";

export type { ImplementationCheck } from "./write-path";
export { DEFAULT_CONFIRM_TIMEOUT_MS, QUOTE_MAX_AGE_MS } from "./write-path";

/** Every row is compared on chain for circuits of up to 8 inputs: 256 rows, 8 aggregate3 calls. */
const MAX_VERIFIED_INPUTS = 8;

/** tapeout takes nIn and nOut as uint32. */
const MAX_U32 = 2 ** 32 - 1;

/** How the tape-out's copy names its call, and a revert of it. */
const TAPEOUT_CALL_WORDS = {
  recipient: "processor",
  call: "tapeout",
  value: "publishing fee",
} as const;
const TAPEOUT_REVERT_WORDS = {
  subject: "tape-out",
  undone: "it published nothing",
  lead: "The tape-out reverted, so nothing was published and its value stayed in the wallet; only gas was spent.",
} as const;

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
export type TapeoutTransaction = WalletTransaction;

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
  /** Why there is no receipt: the caller stopped waiting, it was not mined in time, or nobody answered. */
  cause: PendingCause;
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
  /**
   * The receipt says the transaction reverted, so the value it carried, the publishing fee, stayed
   * in the wallet. False when it went through but taped nothing out on the quoted processor, which
   * spent the value.
   */
  reverted: boolean;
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

interface ProcessorReads {
  codeHash: Hex;
  /** Read only when codeHash is PINNED_PROCESSOR_CODE_HASH. */
  details: {
    name: string;
    fee: bigint;
    held: TransistorCounts;
    dryRun: Simulation<bigint>;
    estimate: Simulation<bigint>;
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
    implementation: pinCheck(settledValue(pins)),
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
  assertFreshQuote(quote.issuedAt);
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
  assertTxHash(txHash);
  if (!quote.ready || quote.fee === null || quote.expectedInfo === null) {
    throw new RangeError(
      "confirmTapeout needs the ready quote the transaction was built from",
    );
  }
  const timeoutMs = confirmTimeout(options.timeoutMs);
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
  assertSameNetwork(quote.network, session.network);

  const waited = await waitForReceipt(
    session,
    txHash,
    timeoutMs,
    signal,
    TAPEOUT_REVERT_WORDS.subject,
  );
  if (!("receipt" in waited)) {
    return {
      status: "PENDING",
      network: session.network,
      txHash,
      reason: waited.reason,
      cause: waited.cause,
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
  { network, reader, request }: ChainSession,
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
    transistorBalance(request, transistors, from, NAND_TOKEN_ID),
    transistorBalance(request, transistors, from, LATCH_TOKEN_ID),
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
      network,
    ),
    simulate(
      () => request("eth_estimateGas", [call, "latest", overrides]),
      (result) => quantity(result, "eth_estimateGas"),
      network,
    ),
  ]);
  return {
    codeHash,
    details: { name, fee, held: { nand, latch }, dryRun, estimate },
  };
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
    blockers: [
      pinsChangedBlocker(
        basics.network,
        basics.implementation.actual,
        "Publishing",
      ),
    ],
  };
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

/** Everything confirmTapeout checks once a receipt exists. It resolves whatever any read does. */
async function confirmMined(
  session: ChainSession,
  expected: Expectation,
  txHash: Hex,
  receipt: MinedReceipt,
): Promise<FailedTapeout | PublishedTapeout> {
  const { transaction, charged } = await readMined(session, txHash, receipt);
  const feePaidWei = feePaid(receipt, transaction, charged);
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
      reverted: true,
      feePaidWei,
      ...(await revertVerdict(
        session,
        txHash,
        transaction,
        receipt,
        (sent) => transactionProblems(expected, sent),
        TAPEOUT_REVERT_WORDS,
      )),
    };
  }

  const events = circuitEvents(receipt.logs, expected.cpu);
  const tapedOut =
    events.tapedOut.find((event) => sameAddress(event.author, expected.from)) ??
    events.tapedOut[0];
  if (tapedOut === undefined) {
    return {
      ...failed,
      reverted: false,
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
    transactionCheck(expected, txHash, transaction, session.network),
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
  return quotedCallProblems(
    {
      from: expected.from,
      to: expected.cpu,
      data: expected.calldata,
      value: expected.fee,
    },
    TAPEOUT_CALL_WORDS,
    transaction,
  );
}

function transactionCheck(
  expected: Expectation,
  txHash: Hex,
  transaction: Settled<MinedTransaction>,
  network: ChainNetwork,
): ConfirmCheck {
  if (!transaction.ok) {
    return {
      id: "transaction",
      outcome: "fail",
      detail: `Transaction ${shortHash(txHash)} could not be read back, so it was not compared with the quote: ${readFailure(transaction.error, network)}`,
    };
  }
  const problems = transactionProblems(expected, transaction.value);
  return problems.length === 0
    ? {
        id: "transaction",
        outcome: "pass",
        detail: `${shortAddress(expected.from)} sent the quoted tapeout call to processor ${shortAddress(expected.cpu)} with exactly the publishing fee, ${okbWords(expected.fee)}.`,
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
        network,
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
        detail: `At block ${blockWords(block)}, TapeOut's factory, both beacons and processor ${shortAddress(cpu)} run the code GateQuest reviewed.`,
      }
    : {
        id: "implementation",
        outcome: "fail",
        detail: `At block ${blockWords(block)}, TapeOut's contracts are not the ones GateQuest reviewed: ${differences.join("; ")}.`,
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
      : `TapedOut reports ${counted(tapedOut.gateCount, "gate")} and ${counted(tapedOut.nState, "state bit")}, where the quote expected ${counted(expected.info.gateCount, "gate")} and ${counted(expected.info.nState, "state bit")}`,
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
        detail: `Processor ${shortAddress(expected.cpu)} emitted TapedOut for circuit #${circuitId} (${counted(tapedOut.gateCount, "gate")}, ${counted(tapedOut.nState, "state bit")}) and minted it to ${shortAddress(author)}.`,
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
      netlistCheck(netlist, expected, circuitId, block, network),
      circuitInfoCheck(info, expected, circuitId, block, network),
      "table" in plan
        ? evaluationCheck(evaluation, plan.table, circuitId, block, network)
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
  network: ChainNetwork,
): ConfirmCheck {
  if (result.status === "rejected") {
    return {
      id: "netlist",
      outcome: "fail",
      detail: unreadDetail(
        `Circuit #${circuitId}'s netlist`,
        result.reason,
        block,
        network,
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
        detail: `The netlist read back at block ${blockWords(block)} is exactly the ${quoted.length} bytes that were quoted.`,
      }
    : {
        id: "netlist",
        outcome: "fail",
        detail: `The netlist read back at block ${blockWords(block)} is ${stored.length} bytes that differ from the ${quoted.length} quoted, first at byte ${firstDifference}.`,
      };
}

function circuitInfoCheck(
  result: PromiseSettledResult<CircuitInfo>,
  expected: Expectation,
  circuitId: bigint,
  block: bigint,
  network: ChainNetwork,
): ConfirmCheck {
  if (result.status === "rejected") {
    return {
      id: "circuitInfo",
      outcome: "fail",
      detail: unreadDetail(
        `Circuit #${circuitId}'s pin and gate counts`,
        result.reason,
        block,
        network,
      ),
    };
  }
  const stored = describeInfo(result.value);
  const quoted = describeInfo(expected.info);
  return stored === quoted
    ? {
        id: "circuitInfo",
        outcome: "pass",
        detail: `The pin and gate counts read back at block ${blockWords(block)} are ${stored}, as quoted.`,
      }
    : {
        id: "circuitInfo",
        outcome: "fail",
        detail: `The pin and gate counts read back at block ${blockWords(block)} are ${stored}, but the quote expected ${quoted}.`,
      };
}

function evaluationCheck(
  result: PromiseSettledResult<ChainEvaluation[]>,
  table: readonly (readonly Bit[])[],
  circuitId: bigint,
  block: bigint,
  network: ChainNetwork,
): ConfirmCheck {
  const place = placeOf(network);
  if (result.status === "rejected") {
    return {
      id: "evaluation",
      outcome: "fail",
      detail: notVisibleYet(result.reason)
        ? `Circuit #${circuitId} is not visible on the RPC node at block ${blockWords(block)} yet, so it was not evaluated. Check again in a moment.`
        : `Circuit #${circuitId} could not be evaluated on ${place} at block ${blockWords(block)}: ${readFailure(result.reason, network)}`,
    };
  }
  const evaluations = result.value;
  const rows = counted(evaluations.length, "row");
  // Verified means every row was compared, so a short answer can never pass.
  if (evaluations.length !== table.length) {
    return {
      id: "evaluation",
      outcome: "fail",
      detail: `${capitalized(place)} returned ${rows} at block ${blockWords(block)}, where the expected truth table has ${table.length}.`,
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
      detail: `${capitalized(place)} evaluated all ${rows} at block ${blockWords(block)}, and every one matches the expected truth table.`,
    };
  }
  return {
    id: "evaluation",
    outcome: "fail",
    detail: `${capitalized(place)}'s outputs at block ${blockWords(block)} differ from the expected truth table in ${counted(mismatches.length, "row")} of ${evaluations.length}; for inputs ${first.evaluation.packedInput} it gave [${first.evaluation.outputs.join(", ")}] where [${first.expected.join(", ")}] was expected.`,
  };
}

// ---------------------------------------------------------------------------------------- helpers

function tapeoutCalldata(bytes: Hex, nIn: number, nOut: number): Hex {
  return encodeFunctionData({
    abi: circuitsAbi,
    functionName: "tapeout",
    args: [bytes, nIn, nOut],
  });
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
  return `${counted(info.nIn, "input")}, ${counted(info.nOut, "output")}, ${counted(info.nState, "state bit")} and ${counted(info.gateCount, "gate")}`;
}

function assertU32(value: number, field: string): void {
  if (!Number.isInteger(value) || value < 0 || value > MAX_U32) {
    throw new RangeError(
      `${field} must be an integer from 0 to ${MAX_U32}, got ${value}`,
    );
  }
}
