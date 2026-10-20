import { type Address, type Hex, X_LAYER } from "@gatequest/tapeout";
import { getAddress, isAddress, numberToHex } from "viem";

/*
 * Wallet access for publishing: find the browser wallets (EIP-6963), connect one, put it on X Layer
 * and hand it a transaction that was prepared and dry-run elsewhere. The wallet holds the keys and
 * signs. Nothing in this module creates, reads or uses a key, or signs anything itself.
 */

/** The part of EIP-1193 used here. `window.ethereum` and every EIP-6963 provider have it. */
export interface Eip1193Provider {
  request(args: {
    readonly method: string;
    readonly params?: readonly unknown[] | object;
  }): Promise<unknown>;
}

/** A browser wallet found on the page. */
export interface WalletInfo {
  /** EIP-6963 uuid, unique per page load; "window.ethereum" for the fallback. Use it as the key. */
  uuid: string;
  /** The name the wallet announced. Any script on the page can announce any name. */
  name: string;
  /**
   * The icon exactly as the wallet announced it, which EIP-6963 requires to be a data URI. Render
   * it only as `<img src={icon}>`, which never runs script. Never insert it as HTML or inline SVG,
   * and never load it with <object>, <embed> or <iframe>: an SVG can carry JavaScript.
   * null for the window.ethereum fallback, which has no icon.
   */
  icon: string | null;
  /** Reverse-DNS id the wallet announced, e.g. "com.example.wallet"; null for the fallback. */
  rdns: string | null;
  provider: Eip1193Provider;
}

/** What discoverWallets needs from `window`. */
export interface WalletDiscoveryTarget {
  addEventListener(type: string, listener: (event: Event) => void): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
  dispatchEvent(event: Event): boolean;
  readonly ethereum?: unknown;
}

/** A transaction built and dry-run for X Layer, ready for the wallet to sign. */
export interface PreparedTransaction {
  chainId: 196;
  /** The account the transaction was prepared and dry-run for. Only that account may send it. */
  from: Address;
  to: Address;
  data: Hex;
  /** Wei. A tapeout must send exactly the processor's TAPEOUT_FEE. */
  value: bigint;
  /** Gas limit, from eth_estimateGas on the same call. */
  gas: bigint;
}

export type WalletErrorCode =
  | "USER_REJECTED"
  | "WRONG_CHAIN"
  | "NO_WALLET"
  | "INSUFFICIENT_FUNDS"
  | "PENDING_REQUEST"
  | "WRONG_ACCOUNT"
  | "INVALID_TRANSACTION"
  | "SENT_ON_OTHER_CHAIN"
  | "SENT_ALTERED"
  | "UNKNOWN";

export interface WalletErrorExplanation {
  code: WalletErrorCode;
  /** Plain copy for the UI: what happened and what to do next. */
  message: string;
}

/** A failure this module detected itself. `message` is for logs; explainWalletError gives the copy. */
export class WalletError extends Error {
  readonly code: WalletErrorCode;
  /** The transaction the wallet sent, for SENT_ON_OTHER_CHAIN and SENT_ALTERED: it exists, but not as prepared. */
  readonly txHash?: Hex;
  /** The chain the wallet sent it on, when that is what went wrong. */
  readonly chainId?: number;

  constructor(
    code: WalletErrorCode,
    message: string,
    options: { cause?: unknown; txHash?: Hex; chainId?: number } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "WalletError";
    this.code = code;
    this.txHash = options.txHash;
    this.chainId = options.chainId;
  }
}

const ANNOUNCE_EVENT = "eip6963:announceProvider";
const REQUEST_EVENT = "eip6963:requestProvider";
const FALLBACK_UUID = "window.ethereum";
const FALLBACK_NAME = "Browser wallet";

/**
 * Finds the browser wallets on the page. Every EIP-6963 wallet is asked to announce itself, and
 * the announcements that arrive within `timeoutMs` are returned in arrival order, one per uuid.
 * When no wallet announces, a provider injected as `window.ethereum` is the only entry.
 */
export function discoverWallets(
  target: WalletDiscoveryTarget,
  timeoutMs: number,
): Promise<WalletInfo[]> {
  const announced = new Map<string, WalletInfo>();
  const onAnnounce = (event: Event): void => {
    const wallet = announcedWallet(event);
    // A wallet announces again whenever any script asks, so one uuid can arrive more than once.
    if (wallet !== null && !announced.has(wallet.uuid)) {
      announced.set(wallet.uuid, wallet);
    }
  };
  // Listen before asking: wallets usually announce inside the dispatchEvent call.
  target.addEventListener(ANNOUNCE_EVENT, onAnnounce);
  target.dispatchEvent(new Event(REQUEST_EVENT));

  return new Promise((resolve) => {
    setTimeout(() => {
      target.removeEventListener(ANNOUNCE_EVENT, onAnnounce);
      resolve(
        announced.size > 0
          ? [...announced.values()]
          : injectedWallet(target.ethereum),
      );
    }, timeoutMs);
  });
}

/** Asks the wallet for access and returns its selected account, EIP-55 checksummed. */
export async function connectWallet(
  provider: Eip1193Provider,
): Promise<Address> {
  const accounts = await provider.request({ method: "eth_requestAccounts" });
  const selected: unknown = Array.isArray(accounts) ? accounts[0] : undefined;
  if (selected === undefined) {
    throw new WalletError("NO_WALLET", "The wallet shared no account.");
  }
  return toAddress(selected);
}

const X_LAYER_CHAIN_ID = numberToHex(X_LAYER.chainId);

/**
 * EIP-3085 parameters for X Layer mainnet, from the OKX network page, chainlist's eip155-196 entry
 * and TapeOut's own client (checked 2026-10-18). The explorer is the EIP-3091 base chainlist lists:
 * wallets append /tx/<hash> or /address/<address>, and OKLink redirects those to its current pages.
 */
const ADD_X_LAYER = {
  chainId: X_LAYER_CHAIN_ID,
  chainName: "X Layer Mainnet",
  nativeCurrency: { name: "OKB", symbol: "OKB", decimals: 18 },
  rpcUrls: [...X_LAYER.rpcUrls],
  blockExplorerUrls: ["https://www.oklink.com/xlayer"],
};

/** wallet_switchEthereumChain's answer for a chain the wallet has not been told about. */
const UNRECOGNIZED_CHAIN = 4902;

/**
 * Puts the wallet on X Layer. A wallet already there sees no prompt. Otherwise the wallet is asked
 * to switch, and to add X Layer first when it does not know chain 196. The chain id is then read
 * again, and anything but 196 is refused with WRONG_CHAIN. A switch the user declines, or one
 * blocked by a request already waiting in the wallet, keeps its original error.
 */
export async function ensureXLayer(provider: Eip1193Provider): Promise<void> {
  if ((await readChainId(provider)) === X_LAYER.chainId) return;
  try {
    await switchToXLayer(provider);
  } catch (error) {
    // Errors the wallet can explain keep their copy. Anything else, say a wallet without
    // wallet_switchEthereumChain, still leaves the user needing to switch by hand.
    if (explainWalletError(error).code !== "UNKNOWN") throw error;
    throw new WalletError(
      "WRONG_CHAIN",
      "The wallet could not switch to X Layer.",
      { cause: error },
    );
  }
  await assertOnXLayer(provider);
}

async function switchToXLayer(provider: Eip1193Provider): Promise<void> {
  try {
    await provider.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: X_LAYER_CHAIN_ID }],
    });
  } catch (error) {
    // MetaMask Mobile reports 4902 inside data.originalError, so look past the outer error.
    const unrecognized = relatedErrors(error).some(
      (related) => related.code === UNRECOGNIZED_CHAIN,
    );
    if (!unrecognized) throw error;
    await provider.request({
      method: "wallet_addEthereumChain",
      params: [ADD_X_LAYER],
    });
  }
}

const TX_HASH = /^0x[0-9a-fA-F]{64}$/;
const HEX_DATA = /^0x(?:[0-9a-fA-F]{2})*$/;
const HEX_QUANTITY = /^0x[0-9a-fA-F]+$/;

/** What eth_sendTransaction receives for a prepared transaction. */
interface WalletRequest {
  from: Address;
  to: Address;
  data: Hex;
  value: Hex;
  gas: Hex;
  chainId: Hex;
}

/**
 * Hands a prepared transaction to the wallet, which signs and broadcasts it, and returns the hash
 * as soon as the wallet answers. Nothing reaches the wallet unless the transaction is well formed,
 * the wallet is on X Layer and its selected account is `tx.from`, all checked right before the
 * request. Where the wallet actually sent it is a separate question, checkSentTransaction, so a
 * wallet that is slow to answer it can never hold up the hash.
 */
export async function sendPreparedTransaction(
  provider: Eip1193Provider,
  tx: PreparedTransaction,
): Promise<Hex> {
  const request = walletRequest(tx);
  await assertOnXLayer(provider);
  await assertSelectedAccount(provider, request.from);
  const hash = await provider.request({
    method: "eth_sendTransaction",
    params: [request],
  });
  if (!isTransactionHash(hash)) {
    throw new WalletError(
      "UNKNOWN",
      `The wallet answered eth_sendTransaction with ${describeValue(hash)}, not a transaction hash.`,
    );
  }
  return hash;
}

/** What the wallet's own record of a transaction it sent says about it. */
export type SentCheck =
  /** The record names X Layer and the prepared recipient, value and calldata. */
  | { kind: "as-prepared" }
  /** The wallet had no record in time, or one that names no chain, so X Layer decides. */
  | { kind: "unknown" }
  /** The record names another chain. A transaction signed for it can never land on X Layer. */
  | { kind: "other-chain"; chainId: number }
  /** The record carries another recipient, value or calldata than GateQuest prepared. */
  | { kind: "altered"; fields: string[] };

/** How long the wallet gets to answer where it sent a transaction. Silence after that means unknown. */
export const FOLLOW_UP_TIMEOUT_MS = 3_000;

/**
 * Asks the wallet for its own record of `hash`, with a deadline. Only that record counts: the chain
 * the wallet is on now says nothing about where an earlier prompt sent the transaction, since the
 * user can switch networks while a prompt is open and many wallets bind a request to the network
 * it arrived on. A wallet that cannot say leaves the question to the receipt on X Layer.
 */
export async function checkSentTransaction(
  provider: Eip1193Provider,
  hash: Hex,
  tx: PreparedTransaction,
  timeoutMs: number = FOLLOW_UP_TIMEOUT_MS,
): Promise<SentCheck> {
  const sent = await answerWithin(
    provider.request({ method: "eth_getTransactionByHash", params: [hash] }),
    timeoutMs,
  );
  if (!isRecord(sent)) return { kind: "unknown" };
  const chainId = quantityOf(sent.chainId);
  if (chainId !== null && chainId !== X_LAYER.chainId) {
    return { kind: "other-chain", chainId };
  }
  const changed = alteredFields(sent, walletRequest(tx));
  if (changed.length > 0) return { kind: "altered", fields: changed };
  return chainId === null ? { kind: "unknown" } : { kind: "as-prepared" };
}

/**
 * The failure a sent check reports, or null when nothing in it says the transaction went anywhere
 * but X Layer as prepared. It keeps the hash: the transaction exists, and must not be forgotten.
 */
export function sentCheckError(
  check: SentCheck,
  hash: Hex,
): WalletError | null {
  switch (check.kind) {
    case "other-chain":
      return new WalletError(
        "SENT_ON_OTHER_CHAIN",
        `The wallet reports that it sent ${hash} on chain ${check.chainId}, not X Layer (${X_LAYER.chainId}).`,
        { txHash: hash, chainId: check.chainId },
      );
    case "altered":
      return new WalletError(
        "SENT_ALTERED",
        `The wallet reports that it sent ${hash} with a different ${check.fields.join(", ")} than GateQuest prepared.`,
        { txHash: hash },
      );
    default:
      return null;
  }
}

/** The request for a well-formed prepared transaction; INVALID_TRANSACTION, before any wallet call, for any other. */
function walletRequest(tx: PreparedTransaction): WalletRequest {
  const problems = [
    tx.chainId === X_LAYER.chainId
      ? undefined
      : `chainId is ${tx.chainId}, not ${X_LAYER.chainId}`,
    isAddress(tx.from, { strict: false })
      ? undefined
      : `from ${describeValue(tx.from)} is not an address`,
    // A wallet might send a transaction without a valid `to` as a contract creation.
    isAddress(tx.to, { strict: false })
      ? undefined
      : `to ${describeValue(tx.to)} is not an address`,
    HEX_DATA.test(tx.data) ? undefined : "data is not hex bytes",
    typeof tx.value === "bigint" && tx.value >= 0n
      ? undefined
      : "value is not a wei amount",
    typeof tx.gas === "bigint" && tx.gas > 0n
      ? undefined
      : "gas is not a positive limit",
  ].filter((problem) => problem !== undefined);
  if (problems.length > 0) {
    throw new WalletError(
      "INVALID_TRANSACTION",
      `The prepared transaction is malformed: ${problems.join("; ")}.`,
    );
  }
  return {
    from: getAddress(tx.from),
    to: getAddress(tx.to),
    data: tx.data,
    value: numberToHex(tx.value),
    gas: numberToHex(tx.gas),
    // Execution-apis transactions carry chainId, so a wallet that checks it refuses another chain too.
    chainId: numberToHex(tx.chainId),
  };
}

/** The wallet's selected account is eth_accounts[0]; anything but the prepared sender is refused. */
async function assertSelectedAccount(
  provider: Eip1193Provider,
  from: Address,
): Promise<void> {
  const accounts = await provider.request({ method: "eth_accounts" });
  const selected: unknown = Array.isArray(accounts) ? accounts[0] : undefined;
  if (selected === undefined) {
    throw new WalletError(
      "NO_WALLET",
      "The wallet shares no account to send from.",
    );
  }
  const account = toAddress(selected);
  if (account !== from) {
    throw new WalletError(
      "WRONG_ACCOUNT",
      `The wallet's selected account is ${account}, but the transaction was prepared for ${from}.`,
    );
  }
}

/** Fields of the transaction a wallet reports that differ from the request; a field it leaves out is not compared. */
function alteredFields(
  sent: Record<string, unknown>,
  request: WalletRequest,
): string[] {
  const input = sent.input ?? sent.data;
  return [
    typeof sent.to === "string" &&
    sent.to.toLowerCase() !== request.to.toLowerCase()
      ? "recipient"
      : undefined,
    typeof sent.value === "string" &&
    HEX_QUANTITY.test(sent.value) &&
    BigInt(sent.value) !== BigInt(request.value)
      ? "value"
      : undefined,
    typeof input === "string" &&
    input.toLowerCase() !== request.data.toLowerCase()
      ? "calldata"
      : undefined,
  ].filter((field) => field !== undefined);
}

/**
 * The answer, or null when the wallet gave none within `timeoutMs`. Follow-up questions come after
 * the wallet sent the transaction, so a wallet that fails or never answers one only means its
 * record is unknown, and the receipt on X Layer decides.
 */
function answerWithin<T>(
  answer: Promise<T>,
  timeoutMs: number,
): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    answer.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

function quantityOf(value: unknown): number | null {
  return typeof value === "string" && HEX_QUANTITY.test(value)
    ? Number.parseInt(value, 16)
    : null;
}

const COPY: Record<WalletErrorCode, string> = {
  USER_REJECTED: "You declined the request in your wallet. Nothing was sent.",
  WRONG_CHAIN:
    "Your wallet isn't on X Layer (chain 196). Switch it to X Layer, then try again. Nothing was sent.",
  NO_WALLET:
    "No wallet is connected. Install or unlock a browser wallet, connect it, then try again.",
  INSUFFICIENT_FUNDS:
    "Your wallet doesn't have enough OKB on X Layer for the fee plus gas. Add OKB on X Layer, then try again. Nothing was sent.",
  PENDING_REQUEST:
    "Your wallet already has a request waiting. Open your wallet, approve or dismiss it, then try again.",
  WRONG_ACCOUNT:
    "The account selected in your wallet isn't the one this transaction was prepared for. Select that account, or prepare the transaction again. Nothing was sent.",
  INVALID_TRANSACTION:
    "This transaction wasn't prepared correctly, so GateQuest didn't hand it to your wallet. Nothing was sent.",
  SENT_ON_OTHER_CHAIN:
    "Your wallet reports that it sent this transaction on another network, not X Layer. GateQuest looks for it on X Layer before it offers to send anything again.",
  SENT_ALTERED:
    "Your wallet reports that it sent a transaction that differs from the one GateQuest prepared. GateQuest looks for it on X Layer before it offers to send anything again.",
  UNKNOWN:
    "Your wallet reported a problem. Check its activity list before you try again, in case the request went through.",
};

/** EIP-1193 provider error codes, plus the -32002 MetaMask returns while a request is waiting. */
const RPC_CODES: ReadonlyMap<number, WalletErrorCode> = new Map([
  [4001, "USER_REJECTED"],
  // Unauthorized: the site may not use this account or method until the wallet is connected.
  [4100, "NO_WALLET"],
  [4901, "WRONG_CHAIN"],
  [UNRECOGNIZED_CHAIN, "WRONG_CHAIN"],
  [-32002, "PENDING_REQUEST"],
]);

/** viem's error names, for failures that come through a viem client. */
const ERROR_NAMES: ReadonlyMap<string, WalletErrorCode> = new Map([
  ["UserRejectedRequestError", "USER_REJECTED"],
  ["InsufficientFundsError", "INSUFFICIENT_FUNDS"],
  ["ChainMismatchError", "WRONG_CHAIN"],
]);

/** Wallets and nodes that lose the code on the way still say what happened in the message. */
const TEXT_PATTERNS: ReadonlyArray<readonly [RegExp, WalletErrorCode]> = [
  [/user rejected|user denied|rejected the request/i, "USER_REJECTED"],
  [/already pending/i, "PENDING_REQUEST"],
  [/insufficient funds/i, "INSUFFICIENT_FUNDS"],
];

/**
 * Turns any failure from a wallet, viem or this module into a code and plain copy for the UI.
 * Codes and error names anywhere in the wrapped errors win over message text.
 */
export function explainWalletError(error: unknown): WalletErrorExplanation {
  const related = relatedErrors(error);
  const code =
    firstDefined(related, structuredCode) ??
    firstDefined(related, textCode) ??
    "UNKNOWN";
  return { code, message: COPY[code] };
}

function structuredCode(
  error: Record<string, unknown>,
): WalletErrorCode | undefined {
  if (error instanceof WalletError) return error.code;
  const byCode =
    typeof error.code === "number" ? RPC_CODES.get(error.code) : undefined;
  return (
    byCode ??
    (typeof error.name === "string" ? ERROR_NAMES.get(error.name) : undefined)
  );
}

function textCode(error: Record<string, unknown>): WalletErrorCode | undefined {
  const text = [error.shortMessage, error.message, error.details]
    .filter((part) => typeof part === "string")
    .join("\n");
  return TEXT_PATTERNS.find(([pattern]) => pattern.test(text))?.[1];
}

/** How many wrapped errors to look at; wallets and viem nest two or three deep. */
const MAX_RELATED_ERRORS = 8;

/**
 * The error and the errors wrapped inside it, outermost first. viem wraps in `cause`. MetaMask
 * reports a node's error as -32603 with the node's error in `data`, and MetaMask Mobile nests the
 * wallet's own error in `data.originalError`.
 */
function relatedErrors(error: unknown): Record<string, unknown>[] {
  const related: Record<string, unknown>[] = [];
  const queue: unknown[] = [error];
  for (
    let index = 0;
    index < queue.length && related.length < MAX_RELATED_ERRORS;
    index += 1
  ) {
    const candidate = queue[index];
    if (!isRecord(candidate) || related.includes(candidate)) continue;
    related.push(candidate);
    queue.push(candidate.cause, candidate.data, candidate.originalError);
  }
  return related;
}

function firstDefined<T, R>(
  items: readonly T[],
  pick: (item: T) => R | undefined,
): R | undefined {
  for (const item of items) {
    const picked = pick(item);
    if (picked !== undefined) return picked;
  }
  return undefined;
}

/** The wallet's chain id, or null when it answers with anything but a hex quantity (EIP-695). */
async function readChainId(provider: Eip1193Provider): Promise<number | null> {
  const chainId = await provider.request({ method: "eth_chainId" });
  return typeof chainId === "string" && /^0x[0-9a-f]+$/i.test(chainId)
    ? Number.parseInt(chainId, 16)
    : null;
}

async function assertOnXLayer(provider: Eip1193Provider): Promise<void> {
  const chainId = await readChainId(provider);
  if (chainId !== X_LAYER.chainId) {
    throw new WalletError(
      "WRONG_CHAIN",
      `The wallet is on chain ${chainId ?? "unknown"}, not X Layer (${X_LAYER.chainId}).`,
    );
  }
}

/** OKX writes an address as "XKO" plus its 40 hex digits; it is the same account as 0x plus them. */
const XKO_ADDRESS = /^xko([0-9a-f]{40})$/i;

function toAddress(account: unknown): Address {
  if (typeof account === "string") {
    const xkoDigits = XKO_ADDRESS.exec(account)?.[1];
    const candidate = xkoDigits === undefined ? account : `0x${xkoDigits}`;
    if (isAddress(candidate, { strict: false })) return getAddress(candidate);
  }
  throw new WalletError(
    "UNKNOWN",
    `The wallet returned ${describeValue(account)} as its account, which is not an address.`,
  );
}

/** The wallet in an announce event, or null when the event carries no well-formed wallet. */
function announcedWallet(event: Event): WalletInfo | null {
  const detail = "detail" in event ? event.detail : undefined;
  if (
    !isRecord(detail) ||
    !isRecord(detail.info) ||
    !isProvider(detail.provider)
  ) {
    return null;
  }
  const { uuid, name, icon, rdns } = detail.info;
  if (
    typeof uuid !== "string" ||
    uuid === "" ||
    typeof name !== "string" ||
    typeof icon !== "string" ||
    typeof rdns !== "string"
  ) {
    return null;
  }
  return { uuid, name, icon, rdns, provider: detail.provider };
}

function injectedWallet(ethereum: unknown): WalletInfo[] {
  if (!isProvider(ethereum)) return [];
  return [
    {
      uuid: FALLBACK_UUID,
      name: FALLBACK_NAME,
      icon: null,
      rdns: null,
      provider: ethereum,
    },
  ];
}

function isProvider(value: unknown): value is Eip1193Provider {
  return isRecord(value) && typeof value.request === "function";
}

function isTransactionHash(value: unknown): value is Hex {
  return typeof value === "string" && TX_HASH.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function describeValue(value: unknown): string {
  return typeof value === "string" ? `"${value}"` : typeof value;
}
