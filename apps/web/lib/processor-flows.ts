import {
  GATEQUEST_PROCESSOR_NAME,
  GATEQUEST_PROCESSOR_SYMBOL,
} from "@gatequest/content";
import {
  type Address,
  type ChainNetwork,
  type CreateProcessorQuote,
  confirmCreateProcessor,
  confirmMint,
  createProcessorTransaction,
  findTransaction,
  MIN_LISTED_SUPPLY_CAP,
  type MintConfirmation,
  type MintQuote,
  mintTransactionFrom,
  type ProcessorConfirmation,
  type ProcessorTerms,
  quoteCreateProcessor,
  quoteMintTransistors,
  X_LAYER,
} from "@gatequest/tapeout";
import { browserStore, type KeyValueStore } from "./draft-storage";
import { formatOkb } from "./okb";
import type { PublishRpc } from "./publish-config";
import { publishFailure } from "./publish-failure";
import {
  decodeQuote,
  encodeQuote,
  type FieldCheck,
  findSent,
  forgetSent,
  hasShape,
  isAddress,
  isArrayOf,
  isBigint,
  isBoolean,
  isHexText,
  isNetworkName,
  isNumber,
  isObject,
  isString,
  orNull,
  rememberSent,
  type SentKind,
} from "./sent-transactions";
import type {
  PublishFlow,
  QuoteChange,
  SentRecorder,
  SentTransaction,
} from "./use-publish";

/**
 * The terms GateQuest's processor is created with (the user's decision of 2026-10-19): its own
 * name and symbol, one plain sentence as its story, the supply TapeOut's app reportedly needs
 * before it lists a processor, and a mint price of 0, so minting a transistor there costs only
 * TapeOut's protocol fee.
 */
export const GATEQUEST_TERMS: Readonly<ProcessorTerms> = Object.freeze({
  name: GATEQUEST_PROCESSOR_NAME,
  symbol: GATEQUEST_PROCESSOR_SYMBOL,
  story:
    "Parent circuits that GateQuest learners wire together from circuits other people published.",
  supplyCap: MIN_LISTED_SUPPLY_CAP,
  mintPrice: 0n,
});

/** A fresh quote that is blocked, on another network, or carries another amount needs a new review. */
function valueChange(
  reviewed: { network: string; ready: boolean },
  fresh: { network: string; ready: boolean },
  before: bigint | null,
  after: bigint | null,
  what: string,
): QuoteChange | null {
  if (!fresh.ready || after === null) return { kind: "blocked" };
  if (fresh.network !== reviewed.network) {
    return {
      kind: "changed",
      message:
        "The network answering GateQuest changed since you reviewed this quote. Check the new quote, then continue.",
    };
  }
  if (after !== before) {
    return {
      kind: "changed",
      message: `The ${what} changed from ${before === null ? "unknown" : formatOkb(before)} to ${formatOkb(after)} since you reviewed it. Check the new quote, then continue.`,
    };
  }
  return null;
}

/** The fields every write path's quote shares, as a stored one must have them. */
const QUOTE_BASICS: Readonly<Record<string, FieldCheck>> = {
  chainId: (value) => value === X_LAYER.chainId,
  network: isNetworkName,
  issuedAt: isNumber,
  blockNumber: isBigint,
  from: isAddress,
  dryRunError: orNull(isObject),
  gasLimit: orNull(isBigint),
  gasPrice: isBigint,
  maxCostWei: orNull(isBigint),
  implementation: isObject,
  // Only a ready quote is ever handed to the wallet, so only one can have been stored.
  ready: (value) => value === true,
  blockers: isArrayOf(isString),
};

const CREATE_QUOTE_SHAPE: Readonly<Record<string, FieldCheck>> = {
  ...QUOTE_BASICS,
  factory: isAddress,
  terms: (value) =>
    hasShape(value, {
      name: isString,
      symbol: isString,
      story: isString,
      supplyCap: isBigint,
      mintPrice: isBigint,
    }),
  issues: isArrayOf(isObject),
  deployFee: isBigint,
  predicted: orNull((value) =>
    hasShape(value, { circuits: isAddress, transistors: isAddress }),
  ),
  notes: isArrayOf(isString),
};

const MINT_QUOTE_SHAPE: Readonly<Record<string, FieldCheck>> = {
  ...QUOTE_BASICS,
  transistors: isAddress,
  transistorsCodeHash: orNull(isHexText),
  cpu: orNull(isAddress),
  registered: isBoolean,
  paired: isBoolean,
  cpuName: orNull(isString),
  id: (value) => value === 0 || value === 1,
  amount: isBigint,
  mintPrice: orNull(isBigint),
  protocolFee: orNull(isBigint),
  supplyCap: orNull(isBigint),
  minted: orNull(isBigint),
  held: orNull(isBigint),
  value: isBigint,
};

function isCreateQuote(value: unknown): value is CreateProcessorQuote {
  return hasShape(value, CREATE_QUOTE_SHAPE);
}

function isMintQuote(value: unknown): value is MintQuote {
  return hasShape(value, MINT_QUOTE_SHAPE);
}

/**
 * Keeps each transaction the wallet sent in `store`. `settled` says which confirmations end the
 * record: a mint's goes with its receipt, while a created processor's stays until it is pinned.
 */
function recorder<Q extends { network: ChainNetwork }, C>(
  kind: SentKind,
  store: () => KeyValueStore | null,
  targetOf: (quote: Q) => Address,
  settled: (confirmation: C) => boolean,
): SentRecorder<Q, C> {
  return {
    sent(txHash, quote, from) {
      rememberSent(store(), {
        kind,
        network: quote.network,
        target: targetOf(quote),
        from,
        digest: null,
        txHash,
        sentAt: Date.now(),
        quote: encodeQuote(quote),
      });
    },
    confirmed(txHash, confirmation) {
      if (settled(confirmation)) forgetSent(store(), txHash);
    },
    absent(txHash) {
      forgetSent(store(), txHash);
    },
  };
}

/**
 * A createCPU this browser sent through `network` and has not seen fail. It is kept after the
 * receipt too, so the page shows the processor it created, and its pin command, until a build pins
 * it, instead of offering to create another.
 */
export function sentProcessorCreation(
  store: KeyValueStore | null,
  network: ChainNetwork,
): SentTransaction<CreateProcessorQuote> | null {
  const record = findSent(store, {
    kind: "create-processor",
    network,
    target: X_LAYER.factory,
  });
  if (record === null) return null;
  const quote = decodeQuote(record.quote);
  if (
    !isCreateQuote(quote) ||
    quote.network !== network ||
    quote.from.toLowerCase() !== record.from.toLowerCase()
  ) {
    return null;
  }
  return { txHash: record.txHash, quote, from: record.from };
}

/** A mint on `transistors` this browser sent through `network` and has not seen a receipt for. */
export function sentMint(
  store: KeyValueStore | null,
  network: ChainNetwork,
  transistors: Address,
): SentTransaction<MintQuote> | null {
  const record = findSent(store, {
    kind: "mint",
    network,
    target: transistors,
  });
  if (record === null) return null;
  const quote = decodeQuote(record.quote);
  if (
    !isMintQuote(quote) ||
    quote.network !== network ||
    quote.transistors.toLowerCase() !== transistors.toLowerCase() ||
    quote.from.toLowerCase() !== record.from.toLowerCase()
  ) {
    return null;
  }
  return { txHash: record.txHash, quote, from: record.from };
}

/** createCPU with GATEQUEST_TERMS, from the user's wallet. */
export function createProcessorFlow(
  rpc: PublishRpc,
): PublishFlow<CreateProcessorQuote, ProcessorConfirmation> {
  return {
    quote: (from, signal) =>
      quoteCreateProcessor({ ...GATEQUEST_TERMS, from, signal, ...rpc }),
    changeSince: (reviewed, fresh) =>
      valueChange(
        reviewed,
        fresh,
        reviewed.deployFee,
        fresh.deployFee,
        "deploy fee",
      ),
    transaction: createProcessorTransaction,
    confirm: (txHash, quote, signal) =>
      confirmCreateProcessor({ txHash, quote, signal, ...rpc }),
    isUnresolved: (confirmation) => confirmation.status === "PENDING",
    locate: (txHash, signal) => findTransaction({ txHash, signal, ...rpc }),
    explainFailure: publishFailure,
    recorder: recorder<CreateProcessorQuote, ProcessorConfirmation>(
      "create-processor",
      () => browserStore("local"),
      (quote) => quote.factory,
      (confirmation) => confirmation.status === "PROCESSOR_FAILED",
    ),
  };
}

/** Mints one NAND transistor (token 0) on the processor whose transistors contract this is. */
export function mintNandFlow(
  transistors: Address,
  rpc: PublishRpc,
): PublishFlow<MintQuote, MintConfirmation> {
  return {
    quote: (from, signal) =>
      quoteMintTransistors({
        transistors,
        id: 0,
        amount: 1n,
        from,
        signal,
        ...rpc,
      }),
    changeSince: (reviewed, fresh) =>
      valueChange(reviewed, fresh, reviewed.value, fresh.value, "mint payment"),
    transaction: mintTransactionFrom,
    confirm: (txHash, quote, signal) =>
      confirmMint({ txHash, quote, signal, ...rpc }),
    isUnresolved: (confirmation) => confirmation.status === "PENDING",
    locate: (txHash, signal) => findTransaction({ txHash, signal, ...rpc }),
    explainFailure: publishFailure,
    recorder: recorder<MintQuote, MintConfirmation>(
      "mint",
      () => browserStore("local"),
      (quote) => quote.transistors,
      (confirmation) => confirmation.status !== "PENDING",
    ),
  };
}
