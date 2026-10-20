/**
 * What GateQuest's write paths share. Publishing a circuit (publish.ts) and setting up a processor
 * (processor-setup.ts) each quote a transaction, hand it to the user's wallet, and confirm what was
 * mined. Nothing here signs or sends anything: it reads TapeOut's implementation pins, dry-runs
 * calls, waits for receipts and reads them, and holds the copy those steps share.
 */
import {
  decodeFunctionResult,
  encodeFunctionData,
  formatEther,
  getAddress,
  isAddress,
  keccak256,
  numberToHex,
} from "viem";
import { transistorsAbi, X_LAYER } from "./chain";
import {
  type ChainSession,
  createChainSession,
  DEFAULT_RPC_TIMEOUT_MS,
  decodeResult,
  quantity,
} from "./client";
import {
  type ChainErrorCode,
  type ChainErrorExplanation,
  explainChainError,
  TapeoutChainError,
} from "./errors";
import {
  beaconAbi,
  EIP1967_IMPLEMENTATION_SLOT,
  type ImplementationPins,
  PINNED_IMPLEMENTATIONS,
  TAPEOUT_BEACONS,
} from "./pins";
import { isHexData, pause } from "./rpc";
import type { Address, ChainNetwork, Hex } from "./types";

/** Token ids on a transistors contract: the NAND() and LATCH() constants of the pinned implementation. */
export const NAND_TOKEN_ID = 0n;
export const LATCH_TOKEN_ID = 1n;

/**
 * What a simulated transaction (a dry run, or the replay of a reverted one) credits its sender with
 * on top of the value it carries, through a state override, so it never fails for funds and the
 * wallet's real balance plays no part in it. rpc.xlayer.tech honoured such an override for eth_call
 * and eth_estimateGas on 2026-10-18.
 */
export const DRY_RUN_HEADROOM_WEI = 10n ** 18n;

/**
 * Margin added to eth_estimateGas. Unused gas is not charged, but a limit that runs short reverts
 * the transaction and still costs its gas. The estimate can fall short when state changes between
 * the quote and inclusion (on the fork, a sender's first circuit on a processor cost about 17,100
 * gas more than a later one), and the node that estimates is not the sequencer that executes
 * (anvil's and rpc.xlayer.tech's estimates of one tape-out differed by 0.3%).
 */
const GAS_MARGIN_PERCENT = 20n;

/**
 * How old a quote its transaction builder still takes. Its dry run, gas estimate and implementation
 * pins describe the block it was read at, and X Layer makes about one block a second, so a quote is
 * taken again right before the wallet prompt rather than kept on screen for minutes.
 */
export const QUOTE_MAX_AGE_MS = 60_000;

/** X Layer makes a block about every second, so the first look for a receipt comes soon. */
const FIRST_POLL_DELAY_MS = 500;
const MAX_POLL_DELAY_MS = 4_000;
/** How long a confirmation waits for a receipt by default; calling it again keeps waiting. */
export const DEFAULT_CONFIRM_TIMEOUT_MS = 120_000;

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

/** Failures that say nothing about the transaction itself: no RPC answered, or the caller stopped. */
const TRANSPORT_FAILURES: ReadonlySet<ChainErrorCode> = new Set([
  "RPC_TIMEOUT",
  "RPC_UNAVAILABLE",
  "RPC_ERROR",
  "WRONG_CHAIN",
  "ABORTED",
]);

/** A transaction for the user's wallet to sign and send. GateQuest never signs or sends it. */
export interface WalletTransaction {
  chainId: typeof X_LAYER.chainId;
  /** The quoted wallet. A wallet whose selected account differs must not send it. */
  from: Address;
  to: Address;
  data: Hex;
  value: bigint;
  gas: bigint;
}

export interface ImplementationCheck {
  /** True when every live value equals its pin. */
  ok: boolean;
  expected: Readonly<ImplementationPins>;
  actual: ImplementationPins;
}

export type BlockTag = "latest" | Hex;

/** A dry run's outcome: its value, or the chain's verdict when it reverted. */
export type Simulation<T> =
  | { ok: true; value: T }
  | { ok: false; error: ChainErrorExplanation };

export type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };

export interface ReceiptLog {
  address: Address;
  topics: Hex[];
  data: Hex;
}

export interface MinedReceipt {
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

export interface MinedTransaction {
  from: Address;
  to: Address | null;
  input: Hex;
  value: bigint;
  gas: bigint;
}

/** Why a sent transaction has no receipt yet. */
export type PendingCause =
  /** The caller stopped waiting, as when the user presses Stop checking. */
  | "stopped"
  /** The network answered, but had not mined the transaction by the deadline. */
  | "not-mined"
  /** No RPC endpoint answered before the deadline. */
  | "no-answer"
  /** A poll failed for a reason that checking again may not fix. */
  | "failed";

export type ReceiptWait =
  | { receipt: MinedReceipt }
  | { reason: string; cause: PendingCause };

/** The call a quote prepared, as a mined transaction is compared with it. */
export interface QuotedCall {
  from: Address;
  to: Address;
  data: Hex;
  value: bigint;
}

/** How a write path's copy names its call: "processor", "tapeout", "TAPEOUT_FEE". */
export interface QuotedCallWords {
  /** What `to` is, before its address. */
  recipient: string;
  /** The function the call runs. */
  call: string;
  /** What the value is called. */
  value: string;
}

/** How a write path's copy names its transaction when it reverted. */
export interface RevertWords {
  /** "tape-out": "this quote's tape-out". */
  subject: string;
  /** "it published nothing" */
  undone: string;
  /** The first sentence of the explanation of a quoted transaction that reverted. */
  lead: string;
}

// ------------------------------------------------------------------------------------ quote reads

/** The factory's implementation slot, both beacons' implementation() and the circuits code hash, at `block`. */
export async function readPins(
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

export async function readCodeHash(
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

/** The implementation check of pins read live. */
export function pinCheck(actual: ImplementationPins): ImplementationCheck {
  return {
    ok: pinDifferences(actual).length === 0,
    expected: PINNED_IMPLEMENTATIONS,
    actual,
  };
}

export function pinDifferences(actual: ImplementationPins): string[] {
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

/** The one blocker of a quote whose implementations differ from the pins; `stays` names what stays off. */
export function pinsChangedBlocker(
  network: ChainNetwork,
  actual: ImplementationPins,
  stays: string,
): string {
  return `TapeOut's contracts on ${placeOf(network)} have changed since GateQuest reviewed them: ${pinDifferences(actual).join("; ")}. ${stays} stays off until the new code has been reviewed.`;
}

/** A dry run's outcome: its value, or the chain's verdict when it reverted. No RPC answering still rejects. */
export async function simulate<T>(
  send: () => Promise<unknown>,
  read: (result: unknown) => T,
  network: ChainNetwork,
): Promise<Simulation<T>> {
  let result: unknown;
  try {
    result = await send();
  } catch (error) {
    if (!isChainVerdict(error)) throw error;
    return { ok: false, error: explainChainError(error, network) };
  }
  return { ok: true, value: read(result) };
}

/** balanceOf(account, tokenId) on a transistors contract, at `block`. */
export function transistorBalance(
  request: ChainSession["request"],
  transistors: Address,
  account: Address,
  tokenId: bigint,
  block: BlockTag = "latest",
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
    block,
  );
}

/** Refuses a quote older than QUOTE_MAX_AGE_MS, so it is taken again right before the wallet signs. */
export function assertFreshQuote(issuedAt: number): void {
  const age = Date.now() - issuedAt;
  if (age > QUOTE_MAX_AGE_MS) {
    throw new RangeError(
      `This quote is ${Math.round(age / 1_000)} s old, older than ${QUOTE_MAX_AGE_MS / 1_000} s. Quote again right before sending, so the fee, the gas and TapeOut's contracts are checked again.`,
    );
  }
}

// ------------------------------------------------------------------------------------ confirmation

/** The transaction hash a confirmation takes, after checking it is one. */
export function assertTxHash(txHash: Hex): void {
  if (!TX_HASH.test(txHash)) {
    throw new RangeError(
      `txHash must be a 32-byte 0x-prefixed hex hash, got "${txHash}"`,
    );
  }
}

/** A confirmation's receipt deadline, after checking it is one. */
export function confirmTimeout(timeoutMs: number | undefined): number {
  const deadline = timeoutMs ?? DEFAULT_CONFIRM_TIMEOUT_MS;
  if (!Number.isFinite(deadline) || deadline <= 0) {
    throw new RangeError(
      `timeoutMs must be a positive number of milliseconds, got ${deadline}`,
    );
  }
  return deadline;
}

/** Refuses to confirm through one network what was quoted through the other. */
export function assertSameNetwork(
  quoted: ChainNetwork,
  session: ChainNetwork,
): void {
  if (session !== quoted) {
    throw new RangeError(
      `The quote was taken through ${placeOf(quoted)}, but these RPC endpoints are ${placeOf(session)}'s; confirm it where it was quoted.`,
    );
  }
}

/**
 * Polls eth_getTransactionReceipt, waiting longer between polls each time, until a receipt comes
 * back. timeoutMs is a deadline: a poll still in flight when it passes is cancelled. Without a
 * receipt the result is the reason the transaction is not confirmed yet, never a thrown error,
 * since it has been sent and may still be mined. `subject` names it in that copy: "Your <subject>
 * was sent".
 */
export async function waitForReceipt(
  { network, request }: ChainSession,
  txHash: Hex,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  subject: string,
): Promise<ReceiptWait> {
  const expired = AbortSignal.timeout(timeoutMs);
  const stop =
    signal === undefined ? expired : AbortSignal.any([signal, expired]);
  const deadline = Date.now() + timeoutMs;
  const place = placeOf(network);
  const sent = `Your ${subject} was sent (tx ${shortHash(txHash)}), but`;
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
        reason: `${sent} it can't be confirmed: ${explainChainError(poll.error, network).message} Check again, and don't send it a second time.`,
        cause: "failed",
      };
    }
    if (signal?.aborted) return { reason: cancelled, cause: "stopped" };
    const left = deadline - Date.now();
    if (left <= 0 || expired.aborted) {
      return answered
        ? {
            reason: `${sent} ${place} has not mined it within ${seconds(timeoutMs)}. It may still be mined, or the wallet may have dropped or replaced it: check again, and don't send it a second time.`,
            cause: "not-mined",
          }
        : {
            reason: `${sent} no ${place} RPC answered, so it can't be confirmed yet. Check again in a moment, and don't send it a second time.`,
            cause: "no-answer",
          };
    }
    // pause rejects only when stop fires, and the checks above then end the wait.
    await settle(
      pause(Math.min(delay, left), "eth_getTransactionReceipt", stop),
    );
    delay = Math.min(delay * 2, MAX_POLL_DELAY_MS);
  }
}

/** How long findTransaction keeps looking by default. X Layer mines a sent transaction within seconds. */
export const DEFAULT_FIND_WINDOW_MS = 12_000;
const FIND_POLL_DELAY_MS = 1_500;

export interface FindTransactionOptions {
  txHash: Hex;
  rpcUrls?: readonly string[];
  /** Accepts a loopback or private-network endpoint such as an anvil fork. */
  allowLocalFork?: boolean;
  /** How long to keep asking about a transaction the network does not know yet. */
  windowMs?: number;
  /** Stops looking; the lookup then rejects with ABORTED. */
  signal?: AbortSignal;
}

export interface TransactionLookup {
  network: ChainNetwork;
  txHash: Hex;
  /**
   * True once the network knows the transaction, mined or waiting to be. False when it answered
   * for the whole window without knowing it: a transaction signed for another chain never reaches
   * this one.
   */
  found: boolean;
}

/**
 * Whether the network knows a transaction, asked through eth_getTransactionByHash until it does or
 * `windowMs` passes, since a transaction just broadcast can take a moment to show up. Rejects when
 * no endpoint answered at all, so "not found" always means the network said so.
 */
export async function findTransaction(
  options: FindTransactionOptions,
): Promise<TransactionLookup> {
  const { txHash, signal } = options;
  assertTxHash(txHash);
  const windowMs = options.windowMs ?? DEFAULT_FIND_WINDOW_MS;
  if (!Number.isFinite(windowMs) || windowMs <= 0) {
    throw new RangeError(
      `windowMs must be a positive number of milliseconds, got ${windowMs}`,
    );
  }
  const session = createChainSession({
    rpcUrls: options.rpcUrls,
    allowLocalFork: options.allowLocalFork,
    signal,
  });
  const deadline = Date.now() + windowMs;
  let answered = false;
  let unanswered: unknown = null;
  for (;;) {
    const poll = await settle(
      session.request("eth_getTransactionByHash", [txHash], {
        timeoutMs: Math.max(
          1,
          Math.min(deadline - Date.now(), DEFAULT_RPC_TIMEOUT_MS),
        ),
      }),
    );
    if (poll.ok && poll.value !== null) {
      return { network: session.network, txHash, found: true };
    }
    if (poll.ok) answered = true;
    else if (
      poll.error instanceof TapeoutChainError &&
      isPollFailure(poll.error)
    ) {
      unanswered = poll.error;
    } else {
      throw poll.error;
    }
    const left = deadline - Date.now();
    if (left <= 0) {
      if (answered) return { network: session.network, txHash, found: false };
      throw unanswered;
    }
    await pause(
      Math.min(FIND_POLL_DELAY_MS, left),
      "eth_getTransactionByHash",
      signal,
    );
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

/** The mined transaction, read back, and the OP Stack operator fee its receipt says it was charged. */
export async function readMined(
  session: ChainSession,
  txHash: Hex,
  receipt: MinedReceipt,
): Promise<{
  transaction: Settled<MinedTransaction>;
  /** gas, L1 data fee and operator fee in wei; null when the operator fee could not be priced. */
  charged: bigint | null;
}> {
  const [transaction, operatorFee] = await Promise.all([
    settle(
      session
        .request("eth_getTransactionByHash", [txHash])
        .then((value) => parseTransaction(value, txHash)),
    ),
    operatorFeeOf(session, receipt),
  ]);
  return {
    transaction,
    charged:
      operatorFee === null
        ? null
        : receipt.gasUsed * receipt.effectiveGasPrice +
          receipt.l1Fee +
          operatorFee,
  };
}

/**
 * What a mined transaction cost its sender in wei: the value it carried when it succeeded (a revert
 * keeps it) plus what the receipt charged; null when either is unknown.
 */
export function feePaid(
  receipt: MinedReceipt,
  transaction: Settled<MinedTransaction>,
  charged: bigint | null,
): bigint | null {
  if (charged === null) return null;
  if (!receipt.succeeded) return charged;
  return transaction.ok ? transaction.value.value + charged : null;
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

/** How the mined transaction differs from the quoted call; [] when it is that call. */
export function quotedCallProblems(
  quoted: QuotedCall,
  words: QuotedCallWords,
  transaction: MinedTransaction,
): string[] {
  return [
    sameAddress(transaction.from, quoted.from)
      ? undefined
      : `it was sent by ${transaction.from}, not by the quoted wallet ${quoted.from}`,
    transaction.to !== null && sameAddress(transaction.to, quoted.to)
      ? undefined
      : `it was sent to ${transaction.to ?? "no address"}, not to ${words.recipient} ${quoted.to}`,
    sameHex(transaction.input, quoted.data)
      ? undefined
      : `its calldata is not the quoted ${words.call} call`,
    transaction.value === quoted.value
      ? undefined
      : `it carried ${okbWords(transaction.value)} instead of the quoted ${words.value} of ${okbWords(quoted.value)}`,
  ].filter((problem) => problem !== undefined);
}

/** Why a reverted transaction did nothing, starting with whether it is the quoted call at all. */
export async function revertVerdict(
  session: ChainSession,
  txHash: Hex,
  transaction: Settled<MinedTransaction>,
  receipt: MinedReceipt,
  problems: (transaction: MinedTransaction) => string[],
  words: RevertWords,
): Promise<{ reason: string; error: ChainErrorExplanation | null }> {
  if (!transaction.ok) {
    return {
      reason: `Transaction ${shortHash(txHash)} reverted, so ${words.undone}. It could not be read back, so whether it was this quote's ${words.subject}, and why it reverted, are not known: ${readFailure(transaction.error, session.network)}`,
      error: null,
    };
  }
  const differences = problems(transaction.value);
  if (differences.length > 0) {
    return {
      reason: `Transaction ${shortHash(txHash)} is not the ${words.subject} this quote prepared: ${differences.join("; ")}. It reverted, so ${words.undone}.`,
      error: null,
    };
  }
  return explainRevert(session, transaction.value, receipt, words.lead);
}

/**
 * Why a mined transaction reverted. A receipt has no revert reason, so the transaction is replayed
 * with eth_call on the state of the block before, from the same sender with a balance override.
 * A replay that does not revert means the block the transaction landed in changed something it
 * relied on. Running out of gas is read from the receipt instead, since a replay without the
 * transaction's gas limit would not run out.
 */
async function explainRevert(
  { network, request }: ChainSession,
  transaction: MinedTransaction,
  receipt: MinedReceipt,
  lead: string,
): Promise<{ reason: string; error: ChainErrorExplanation | null }> {
  // An out-of-gas inside a proxy's delegatecall leaves the proxy 1/64 of the gas to revert with.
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
    const explanation = explainChainError(replay.error, network);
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

/** A check's detail when what it compares could not be read at `block`. */
export function unreadDetail(
  subject: string,
  error: unknown,
  block: bigint,
  network: ChainNetwork,
): string {
  return notVisibleYet(error)
    ? `${subject} is not visible on the RPC node at block ${blockWords(block)} yet. Check again in a moment.`
    : `${subject} could not be read at block ${blockWords(block)}: ${readFailure(error, network)}`;
}

/**
 * A read pinned to the receipt's block that came back empty, or that the node refused for not
 * having the block: the node serving the read is behind the one that served the receipt.
 */
export function notVisibleYet(error: unknown): boolean {
  return (
    error instanceof TapeoutChainError &&
    (error.code === "CIRCUIT_NOT_FOUND" ||
      (error.code === "RPC_ERROR" && BLOCK_NOT_SERVED.test(error.message)))
  );
}

/** Why a read behind a check failed, in plain copy that ends with what to do. */
export function readFailure(error: unknown, network: ChainNetwork): string {
  const place = placeOf(network);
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
  return explainChainError(error, network).message;
}

// ------------------------------------------------------------------------------------ RPC parsing

export function parseReceipt(value: unknown): MinedReceipt | null {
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

export function hexResult(value: unknown, what: string): Hex {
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
export async function callView<T>(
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
export function isChainVerdict(error: unknown): error is TapeoutChainError {
  return (
    error instanceof TapeoutChainError && !TRANSPORT_FAILURES.has(error.code)
  );
}

export async function settle<T>(promise: Promise<T>): Promise<Settled<T>> {
  try {
    return { ok: true, value: await promise };
  } catch (error) {
    return { ok: false, error };
  }
}

/** The value of a settled read, or its failure thrown again. */
export function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

export function withMargin(estimate: bigint): bigint {
  return estimate + (estimate * GAS_MARGIN_PERCENT + 99n) / 100n;
}

/** Freezes an object and everything reachable from it, so a frozen quote cannot be edited in place. */
export function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/** Where a result came from, in copy: X Layer, or a local fork of it. */
export function placeOf(network: ChainNetwork): string {
  return network === "local-fork" ? "the local fork of X Layer" : X_LAYER.name;
}

export function capitalized(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

export function checksummed(address: Address, field: string): Address {
  if (!isAddress(address, { strict: false })) {
    throw new RangeError(
      `${field} must be a 20-byte hex address, got "${address}"`,
    );
  }
  return getAddress(address);
}

export function sameAddress(a: Address, b: Address): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

export function sameHex(a: Hex, b: Hex): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

export function shortAddress(address: Address): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export function shortHash(hash: Hex): string {
  return `${hash.slice(0, 10)}…${hash.slice(-6)}`;
}

/** 600 -> "0.6 s", 120000 -> "120 s". */
function seconds(ms: number): string {
  return `${Number((ms / 1_000).toFixed(1))} s`;
}

export function counted(count: number | bigint, noun: string): string {
  return `${count} ${noun}${count === 1 || count === 1n ? "" : "s"}`;
}

// A fixed locale, so the copy reads the same on every machine that runs it.
const GROUPED = new Intl.NumberFormat("en-US");

/** A block number as the app prints it: 73700031n -> "73,700,031". */
export function blockWords(block: bigint): string {
  return GROUPED.format(block);
}

/** An exact amount of OKB: 1300000000000000n -> "0.0013 OKB". */
export function okbWords(wei: bigint): string {
  return `${formatEther(wei)} OKB`;
}
