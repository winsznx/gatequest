import {
  type Address,
  type Bit,
  type ChainNetwork,
  confirmTapeout,
  decodeNetlist,
  findTransaction,
  type Hex,
  type Netlist,
  netlistDigest,
  quoteTapeout,
  type TapeoutConfirmation,
  type TapeoutQuote,
  tapeoutTransaction,
} from "@gatequest/tapeout";
import { hexToBytes } from "viem";
import { browserStore, type KeyValueStore } from "./draft-storage";
import { formatOkb } from "./okb";
import type { PublishRpc } from "./publish-config";
import { publishFailure } from "./publish-failure";
import {
  decodeQuote,
  encodeQuote,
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
} from "./sent-transactions";
import type {
  PublishFlow,
  QuoteChange,
  SentRecorder,
  SentTransaction,
} from "./use-publish";

/** A compiled board on its way to a processor, with the outputs its local preview expects. */
export interface PublishRequest {
  cpu: Address;
  netlist: Netlist;
  /**
   * The local preview's outputs: row i for the inputs whose LSB-first packing is i. confirmTapeout
   * compares every row X Layer evaluates with it, and only that makes a tape-out verified.
   */
  expectedTruthTable: readonly (readonly Bit[])[];
}

/**
 * confirmTapeout evaluates every row on chain only for circuits without state of up to 8 inputs,
 * and refuses an expected table for any other circuit, so the table goes along only then.
 */
const MAX_COMPARED_INPUTS = 8;

export function comparedOnChain(quote: TapeoutQuote): boolean {
  return (
    quote.expectedInfo !== null &&
    quote.expectedInfo.nState === 0 &&
    quote.nIn <= MAX_COMPARED_INPUTS
  );
}

/**
 * What a fresh quote changed that the user agreed to in the review. The fee is the amount the
 * transaction carries; gas is an estimate the wallet prices again anyway, and the predicted circuit
 * id was only ever a prediction, so neither sends the user back.
 */
export function tapeoutQuoteChange(
  reviewed: TapeoutQuote,
  fresh: TapeoutQuote,
): QuoteChange | null {
  if (!fresh.ready || fresh.fee === null) return { kind: "blocked" };
  if (fresh.network !== reviewed.network) {
    return {
      kind: "changed",
      message:
        "The network answering GateQuest changed since you reviewed this quote. Check the new quote, then publish.",
    };
  }
  if (fresh.fee !== reviewed.fee) {
    const before = reviewed.fee === null ? "unknown" : formatOkb(reviewed.fee);
    return {
      kind: "changed",
      message: `The publishing fee changed from ${before} to ${formatOkb(fresh.fee)} since you reviewed it. Check the new quote, then publish.`,
    };
  }
  return null;
}

/** keccak256 of the netlist bytes a quote carries: what the board's compiled digest is compared with. */
function quoteDigest(quote: TapeoutQuote): Hex {
  return netlistDigest(hexToBytes(quote.bytes));
}

const COUNTS_SHAPE = { nand: isNumber, latch: isNumber, ref: isNumber };
const TRANSISTOR_COUNTS_SHAPE = { nand: isBigint, latch: isBigint };
const INFO_SHAPE = {
  nIn: isNumber,
  nOut: isNumber,
  nState: isNumber,
  gateCount: isNumber,
};

/** Every field of a TapeoutQuote, as a stored one must have them. Only a ready quote is ever sent. */
const TAPEOUT_QUOTE_SHAPE = {
  chainId: (value: unknown) => value === 196,
  network: isNetworkName,
  issuedAt: isNumber,
  blockNumber: isBigint,
  cpu: isAddress,
  cpuName: orNull(isString),
  registered: isBoolean,
  processorCodeHash: orNull(isHexText),
  from: isAddress,
  netlist: isObject,
  bytes: isHexText,
  nIn: isNumber,
  nOut: isNumber,
  counts: (value: unknown) => hasShape(value, COUNTS_SHAPE),
  issues: isArrayOf(isObject),
  children: isArrayOf(isObject),
  expectedInfo: (value: unknown) => hasShape(value, INFO_SHAPE),
  fee: isBigint,
  transistors: (value: unknown) =>
    hasShape(value, {
      needed: (needed: unknown) => hasShape(needed, TRANSISTOR_COUNTS_SHAPE),
      held: orNull((held: unknown) => hasShape(held, TRANSISTOR_COUNTS_SHAPE)),
    }),
  predictedCircuitId: orNull(isBigint),
  dryRunError: orNull(isObject),
  gasLimit: orNull(isBigint),
  gasPrice: isBigint,
  maxCostWei: orNull(isBigint),
  implementation: isObject,
  ready: (value: unknown) => value === true,
  blockers: isArrayOf(isString),
};

function isTapeoutQuote(value: unknown): value is TapeoutQuote {
  return hasShape(value, TAPEOUT_QUOTE_SHAPE);
}

/**
 * A stored quote read back, with its netlist decoded again from the bytes it carries, so nothing
 * but bytes the board compiled to with this digest is ever evaluated. Null when it is not one.
 */
function storedTapeoutQuote(json: unknown, digest: Hex): TapeoutQuote | null {
  const quote = decodeQuote(json);
  if (!isTapeoutQuote(quote)) return null;
  try {
    const bytes = hexToBytes(quote.bytes);
    if (netlistDigest(bytes).toLowerCase() !== digest.toLowerCase()) {
      return null;
    }
    const elements = decodeNetlist(bytes, quote.nIn);
    return {
      ...quote,
      netlist: { nIn: quote.nIn, nOut: quote.nOut, elements },
    };
  } catch {
    // Bytes that do not decode as TAP-02 were not written by this page; there is nothing to pick up.
    return null;
  }
}

/** Keeps each tape-out the wallet sent in `store` until a receipt says what it did. */
function tapeoutRecorder(
  store: () => KeyValueStore | null,
): SentRecorder<TapeoutQuote, TapeoutConfirmation> {
  return {
    sent(txHash, quote, from) {
      rememberSent(store(), {
        kind: "tapeout",
        network: quote.network,
        target: quote.cpu,
        from,
        digest: quoteDigest(quote),
        txHash,
        sentAt: Date.now(),
        quote: encodeQuote(quote),
      });
    },
    confirmed(txHash, confirmation) {
      if (confirmation.status !== "PENDING") forgetSent(store(), txHash);
    },
    absent(txHash) {
      forgetSent(store(), txHash);
    },
  };
}

/**
 * The tape-out of the board with `digest` that this browser sent to `cpu` and has not seen a
 * receipt for, so the page checks it before it offers to publish the same board again.
 */
export function sentTapeout(
  store: KeyValueStore | null,
  match: { network: ChainNetwork; cpu: Address; digest: Hex },
): SentTransaction<TapeoutQuote> | null {
  const record = findSent(store, {
    kind: "tapeout",
    network: match.network,
    target: match.cpu,
    digest: match.digest,
  });
  if (record === null) return null;
  const quote = storedTapeoutQuote(record.quote, match.digest);
  if (
    quote === null ||
    quote.network !== match.network ||
    quote.cpu.toLowerCase() !== match.cpu.toLowerCase() ||
    quote.from.toLowerCase() !== record.from.toLowerCase()
  ) {
    return null;
  }
  return { txHash: record.txHash, quote, from: record.from };
}

/** A tape-out of `request` as a publish flow: quoted, sent by the user's wallet, confirmed. */
export function tapeoutFlow(
  request: PublishRequest,
  rpc: PublishRpc,
): PublishFlow<TapeoutQuote, TapeoutConfirmation> {
  return {
    quote: (from, signal) =>
      quoteTapeout({
        cpu: request.cpu,
        netlist: request.netlist,
        from,
        signal,
        ...rpc,
      }),
    changeSince: tapeoutQuoteChange,
    transaction: tapeoutTransaction,
    confirm: (txHash, quote, signal) =>
      confirmTapeout({
        txHash,
        quote,
        signal,
        ...rpc,
        ...(comparedOnChain(quote)
          ? { expectedTruthTable: request.expectedTruthTable }
          : {}),
      }),
    isUnresolved: (confirmation) => confirmation.status === "PENDING",
    locate: (txHash, signal) => findTransaction({ txHash, signal, ...rpc }),
    explainFailure: publishFailure,
    recorder: tapeoutRecorder(() => browserStore("local")),
  };
}
