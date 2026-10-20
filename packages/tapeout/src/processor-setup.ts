/**
 * Setting up a TapeOut processor on X Layer, in the same three steps as publishing a circuit, none
 * of which signs or sends anything. quoteCreateProcessor reads and dry-runs the factory's createCPU,
 * createProcessorTransaction turns a ready quote into the transaction for the user's wallet, and
 * confirmCreateProcessor reads the receipt and the new processor back before anyone calls it
 * created. quoteMintTransistors, mintTransactionFrom and confirmMint do the same for minting NAND
 * or LATCH transistors on a processor, which a NAND-native tape-out burns.
 */
import {
  type DecodeEventLogReturnType,
  decodeEventLog,
  decodeFunctionResult,
  encodeFunctionData,
  numberToHex,
  zeroAddress,
} from "viem";
import { circuitsAbi, factoryAbi, transistorsAbi, X_LAYER } from "./chain";
import {
  type ChainSession,
  createChainSession,
  decodeResult,
  quantity,
} from "./client";
import type { ChainErrorExplanation } from "./errors";
import {
  PINNED_PROCESSOR_CODE_HASH,
  PINNED_TRANSISTORS_PROXY_CODE_HASH,
} from "./pins";
import type { Address, ChainNetwork, Hex } from "./types";
import {
  assertFreshQuote,
  assertSameNetwork,
  assertTxHash,
  type BlockTag,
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
  type MinedReceipt,
  type MinedTransaction,
  okbWords,
  type PendingCause,
  pinCheck,
  pinDifferences,
  pinsChangedBlocker,
  placeOf,
  type QuotedCall,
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

/**
 * Smallest supply cap quoteCreateProcessor accepts unless told otherwise. TapeOut's own app
 * reportedly lists an X Layer processor only when its supplyCap is at least 10,000 and at least one
 * transistor has been minted on it. cerebr-TAPEOUT.md section 2 read that rule from TapeOut's client
 * bundle; write-path-verification.md section 10 did not verify it.
 */
export const MIN_LISTED_SUPPLY_CAP = 10_000n;

/** Longest story quoteCreateProcessor accepts, in characters (Unicode code points). */
export const MAX_STORY_LENGTH = 280;

/**
 * Longest processor name accepted, in UTF-16 code units. packages/content refuses longer names and
 * names with control characters, so circuits on such a processor could not join the curated
 * registry.
 */
const MAX_NAME_LENGTH = 100;

const MAX_UINT256 = 2n ** 256n - 1n;

/**
 * Words kept out of a processor's name and symbol (internal/research/landscape-and-rules.md section
 * 8). X Layer's terms of service forbid using its brands, or ones confusingly similar, without
 * written approval, and third parties already run processors called "TapeOut" and "X Layer
 * TapeOut" there. Spaces, dots, dashes and underscores inside a word do not get it through.
 */
const RESERVED_WORDS: readonly {
  word: string;
  pattern: RegExp;
  why: string;
}[] = [
  {
    word: "TapeOut",
    pattern: /tape[\s._-]*out/iu,
    why: "A processor with TapeOut in its name could pass for TapeOut's own",
  },
  {
    word: "X Layer",
    pattern: /x[\s._-]*layer/iu,
    why: "X Layer's terms forbid using its brands without written approval",
  },
  {
    word: "OKX",
    pattern: /okx/iu,
    why: "X Layer's terms forbid using its affiliates' brands, such as OKX, without written approval",
  },
];

/** How the copy names each call, and a revert of it. */
const CREATE_CALL_WORDS = {
  recipient: "the TapeOut factory",
  call: "createCPU",
  value: "deploy fee",
} as const;
const CREATE_REVERT_WORDS = {
  subject: "processor creation",
  undone: "it created no processor",
  lead: "Creating the processor reverted, so no processor was created and its value stayed in the wallet; only gas was spent.",
} as const;
const MINT_CALL_WORDS = {
  recipient: "transistors contract",
  call: "mint",
  value: "mint payment",
} as const;
const MINT_REVERT_WORDS = {
  subject: "mint",
  undone: "it minted nothing",
  lead: "The mint reverted, so no transistors were minted and its value stayed in the wallet; only gas was spent.",
} as const;

/** Grouped like the rest of the app's numbers: 10,000. */
const GROUPED = new Intl.NumberFormat("en-US");

// ------------------------------------------------------------------------------------------ terms

/** What createCPU is called with. */
export interface ProcessorTerms {
  /** name() of the new processor, shown wherever its circuits are. */
  name: string;
  symbol: string;
  /** story() on its transistors contract: a few sentences about the processor. */
  story: string;
  /** Transistors that can ever be minted on it, NAND and LATCH together (createCPU's transistorSupply). */
  supplyCap: bigint;
  /** Wei per transistor, owed to the creator on every mint on top of the protocol fee. */
  mintPrice: bigint;
}

export type ProcessorTermField = keyof ProcessorTerms;

export interface ProcessorTermIssue {
  field: ProcessorTermField;
  /** Plain copy: what is wrong and how to fix it. */
  message: string;
}

export interface ProcessorTermOptions {
  /** Smallest supplyCap accepted. Defaults to MIN_LISTED_SUPPLY_CAP. */
  minSupplyCap?: bigint;
}

/**
 * Every reason GateQuest would not create a processor with these terms; [] when it would. The
 * factory itself accepts any terms, empty strings and a supply of 0 included, so these are
 * GateQuest's rules, checked without reading the chain.
 */
export function checkProcessorTerms(
  terms: ProcessorTerms,
  options: ProcessorTermOptions = {},
): ProcessorTermIssue[] {
  const minSupplyCap = options.minSupplyCap ?? MIN_LISTED_SUPPLY_CAP;
  assertWei(minSupplyCap, "minSupplyCap");
  assertBigInt(terms.supplyCap, "supplyCap");
  assertBigInt(terms.mintPrice, "mintPrice");
  return [
    ...labelIssues("name", terms.name),
    ...labelIssues("symbol", terms.symbol),
    ...storyIssues(terms.story),
    ...supplyCapIssues(terms.supplyCap, minSupplyCap),
    ...uint256Issues("mintPrice", "mint price", terms.mintPrice),
  ];
}

function labelIssues(
  field: "name" | "symbol",
  text: string,
): ProcessorTermIssue[] {
  if (text.trim() === "") {
    return [{ field, message: `Give the processor a ${field}.` }];
  }
  const issues: ProcessorTermIssue[] = [];
  const folded = text.normalize("NFKC");
  for (const { word, pattern, why } of RESERVED_WORDS) {
    if (pattern.test(folded)) {
      issues.push({
        field,
        message: `The ${field} contains "${word}". ${why}, so choose a ${field} without it.`,
      });
    }
  }
  if (hasControlCharacter(text)) {
    issues.push({
      field,
      message: `The ${field} contains a control character, such as a line break. Remove it.`,
    });
  }
  if (field === "name" && text.length > MAX_NAME_LENGTH) {
    issues.push({
      field,
      message: `The name is ${text.length} characters long. Keep it to ${MAX_NAME_LENGTH} or fewer.`,
    });
  }
  return issues;
}

function storyIssues(story: string): ProcessorTermIssue[] {
  const length = [...story].length;
  return length > MAX_STORY_LENGTH
    ? [
        {
          field: "story",
          message: `The story is ${length} characters long. Keep it to ${MAX_STORY_LENGTH} or fewer.`,
        },
      ]
    : [];
}

function supplyCapIssues(
  supplyCap: bigint,
  minSupplyCap: bigint,
): ProcessorTermIssue[] {
  const range = uint256Issues("supplyCap", "supply cap", supplyCap);
  if (range.length > 0 || supplyCap >= minSupplyCap) return range;
  const shortBy = `The supply cap is ${GROUPED.format(supplyCap)}, below ${GROUPED.format(minSupplyCap)}.`;
  return [
    {
      field: "supplyCap",
      message:
        minSupplyCap === MIN_LISTED_SUPPLY_CAP
          ? `${shortBy} TapeOut's app reportedly lists a processor only once its supply cap is at least ${GROUPED.format(MIN_LISTED_SUPPLY_CAP)}, a rule read from TapeOut's client code and not verified, so GateQuest asks for at least that.`
          : `${shortBy} Raise it to at least ${GROUPED.format(minSupplyCap)}.`,
    },
  ];
}

function uint256Issues(
  field: "supplyCap" | "mintPrice",
  words: string,
  value: bigint,
): ProcessorTermIssue[] {
  if (value < 0n) {
    return [{ field, message: `The ${words} can't be negative.` }];
  }
  if (value > MAX_UINT256) {
    return [
      {
        field,
        message: `The ${words} is larger than createCPU can take, which is 2^256 - 1.`,
      },
    ];
  }
  return [];
}

// --------------------------------------------------------------------------- processor: the quote

export interface QuoteCreateProcessorOptions
  extends ProcessorTerms,
    ProcessorTermOptions {
  /** The wallet that will sign and become the creator. The dry run runs as this address. */
  from: Address;
  /** RPC endpoints in order of preference. Defaults to X_LAYER.rpcUrls. */
  rpcUrls?: readonly string[];
  /** Accepts a loopback or private-network endpoint such as an anvil fork; the quote is then marked "local-fork". */
  allowLocalFork?: boolean;
  /** Cancels the reads still in flight; the quote then rejects with ABORTED. */
  signal?: AbortSignal;
}

/** The two contracts createCPU makes: the processor (its circuits contract) and its transistors. */
export interface ProcessorAddresses {
  circuits: Address;
  transistors: Address;
}

/**
 * Everything checked before createCPU is signed. A quote is data: it holds no connection, it is
 * frozen, and taking another one is the way to refresh it. When `implementation.ok` is false
 * nothing else read from TapeOut's contracts is used: those fields are null, and `blockers` holds
 * that line before any problem with the terms.
 */
export interface CreateProcessorQuote {
  chainId: typeof X_LAYER.chainId;
  /** "local-fork" when it was read from a local node such as an anvil fork; never show it as X Layer's. */
  network: ChainNetwork;
  /** When the quote's first read was sent, in milliseconds since the epoch (Date.now()). */
  issuedAt: number;
  /** Latest block when the quote started; every read behind it ran at this block or a later one. */
  blockNumber: bigint;
  /** The TapeOut factory the transaction goes to. */
  factory: Address;
  from: Address;
  /** A frozen copy of the terms that were quoted. */
  terms: ProcessorTerms;
  /** checkProcessorTerms of the terms; [] when GateQuest accepts them. */
  issues: ProcessorTermIssue[];
  /**
   * Live deployFee in wei, which createProcessorTransaction sends exactly: createCPU reverts below
   * it, and credits anything above it to factory.owed(from). Null when it was not read.
   */
  deployFee: bigint | null;
  /**
   * The addresses the dry run created. The real ones differ if someone else creates a processor
   * first. Null when the dry run failed or did not run.
   */
  predicted: ProcessorAddresses | null;
  /** Why the dry run failed; null when it returned addresses or did not run. */
  dryRunError: ChainErrorExplanation | null;
  /** eth_estimateGas of the same call, plus the margin publishing uses. */
  gasLimit: bigint | null;
  /** eth_gasPrice when the quote was taken. */
  gasPrice: bigint;
  /**
   * An estimate, not a bound: deployFee + gasLimit × gasPrice, what creating the processor costs
   * if the wallet pays the quoted gas price. The wallet picks the price it pays and the base fee
   * can rise before inclusion. OP Stack L1 data and operator fees are not included; the
   * confirmation adds what a receipt reports.
   */
  maxCostWei: bigint | null;
  implementation: ImplementationCheck;
  /** Plain copy that blocks nothing: what to do once the processor exists. */
  notes: string[];
  /** True only when nothing stands in the way; `blockers` is then empty. */
  ready: boolean;
  /** Plain copy for every reason the quote is not ready. */
  blockers: string[];
}

/** Quotes quoteCreateProcessor produced. createProcessorTransaction takes no other object. */
const issuedCreateQuotes = new WeakSet<CreateProcessorQuote>();

/**
 * Reads and dry-runs everything a createCPU with these terms from `from` depends on, and says
 * whether it is ready to sign. Problems with the terms and chain facts that block it become
 * `blockers`; a read that no RPC answers rejects with a TapeoutChainError instead.
 */
export async function quoteCreateProcessor(
  options: QuoteCreateProcessorOptions,
): Promise<CreateProcessorQuote> {
  const from = checksummed(options.from, "from");
  const terms: ProcessorTerms = deepFreeze({
    name: options.name,
    symbol: options.symbol,
    story: options.story,
    supplyCap: options.supplyCap,
    mintPrice: options.mintPrice,
  });
  const issues = checkProcessorTerms(terms, options);
  const encodable = issues.every(
    ({ field }) => field !== "supplyCap" && field !== "mintPrice",
  );
  const session = createChainSession({
    rpcUrls: options.rpcUrls,
    allowLocalFork: options.allowLocalFork,
    signal: options.signal,
  });
  const { network, request } = session;

  const issuedAt = Date.now();
  const blockNumber = await session.reader.getBlockNumber();
  const deployFee = readDeployFee(request, "latest");
  // Settled, so that when the pins differ, reads that broke under the new code cannot hide that.
  const [pins, gasPrice, fee, dryRun] = await Promise.allSettled([
    readPins(request, "latest"),
    request("eth_gasPrice", []).then((price) =>
      quantity(price, "eth_gasPrice"),
    ),
    deployFee,
    encodable
      ? deployFee.then((value) => dryRunCreate(session, from, terms, value))
      : Promise.resolve(null),
  ]);
  const implementation = pinCheck(settledValue(pins));
  const basics = {
    chainId: X_LAYER.chainId,
    network,
    issuedAt,
    blockNumber,
    factory: X_LAYER.factory,
    from,
    terms,
    issues,
    gasPrice: settledValue(gasPrice),
    implementation,
    notes: listingNotes(terms.supplyCap),
  };
  const termLines = issues.map((issue) => issue.message);
  if (!implementation.ok) {
    return issueCreateQuote({
      ...basics,
      deployFee: null,
      predicted: null,
      dryRunError: null,
      gasLimit: null,
      maxCostWei: null,
      ready: false,
      blockers: [
        pinsChangedBlocker(
          network,
          implementation.actual,
          "Creating a processor",
        ),
        ...termLines,
      ],
    });
  }
  const deployFeeWei = settledValue(fee);
  const simulation = settledValue(dryRun);
  const gasLimit =
    simulation?.estimate.ok === true
      ? withMargin(simulation.estimate.value)
      : null;
  const blockers = [
    ...termLines,
    ...simulationBlockers(simulation, network, "creating this processor"),
  ];
  return issueCreateQuote({
    ...basics,
    deployFee: deployFeeWei,
    predicted: simulation?.dryRun.ok === true ? simulation.dryRun.value : null,
    dryRunError:
      simulation !== null && !simulation.dryRun.ok
        ? simulation.dryRun.error
        : null,
    gasLimit,
    maxCostWei:
      gasLimit === null ? null : deployFeeWei + gasLimit * basics.gasPrice,
    ready: blockers.length === 0,
    blockers,
  });
}

/**
 * The createCPU transaction a ready quote describes, for the quoted wallet to send: to the factory,
 * carrying exactly the quoted deployFee. Throws RangeError for a quote that is not ready, is older
 * than QUOTE_MAX_AGE_MS, or is not one quoteCreateProcessor returned.
 */
export function createProcessorTransaction(
  quote: CreateProcessorQuote,
): WalletTransaction {
  if (!issuedCreateQuotes.has(quote)) {
    throw new RangeError(
      "createProcessorTransaction takes a quote exactly as quoteCreateProcessor returned it. Quote again instead of building or changing one.",
    );
  }
  if (!quote.ready || quote.deployFee === null || quote.gasLimit === null) {
    throw new RangeError(
      `This processor is not ready to create: ${quote.blockers.join(" ")}`,
    );
  }
  assertFreshQuote(quote.issuedAt);
  return Object.freeze({
    chainId: X_LAYER.chainId,
    from: quote.from,
    to: quote.factory,
    data: createCalldata(quote.terms),
    value: quote.deployFee,
    gas: quote.gasLimit,
  });
}

interface CreateSimulation {
  dryRun: Simulation<ProcessorAddresses>;
  estimate: Simulation<bigint>;
}

/** createCPU from `from` carrying deployFee, dry-run and estimated with a balance override. */
async function dryRunCreate(
  { network, request }: ChainSession,
  from: Address,
  terms: ProcessorTerms,
  deployFee: bigint,
): Promise<CreateSimulation> {
  const call = {
    from,
    to: X_LAYER.factory,
    data: createCalldata(terms),
    value: numberToHex(deployFee),
  };
  const overrides = {
    [from]: { balance: numberToHex(deployFee + DRY_RUN_HEADROOM_WEI) },
  };
  const [dryRun, estimate] = await Promise.all([
    simulate(
      () => request("eth_call", [call, "latest", overrides]),
      (result): ProcessorAddresses => {
        const [transistors, circuits] = decodeResult("createCPU", () =>
          decodeFunctionResult({
            abi: factoryAbi,
            functionName: "createCPU",
            data: hexResult(result, "the createCPU dry run"),
          }),
        );
        return { circuits, transistors };
      },
      network,
    ),
    simulate(
      () => request("eth_estimateGas", [call, "latest", overrides]),
      (result) => quantity(result, "eth_estimateGas"),
      network,
    ),
  ]);
  return { dryRun, estimate };
}

/** One line for a dry run that failed, or for gas the node could not estimate once it passed. */
function simulationBlockers(
  simulation: {
    dryRun: Simulation<unknown>;
    estimate: Simulation<bigint>;
  } | null,
  network: ChainNetwork,
  action: string,
): string[] {
  if (simulation === null) return [];
  const place = placeOf(network);
  if (!simulation.dryRun.ok) {
    return [
      `A dry run of ${action} on ${place} failed: ${simulation.dryRun.error.message}`,
    ];
  }
  return simulation.estimate.ok
    ? []
    : [
        `${capitalized(place)} could not estimate the gas for ${action}: ${simulation.estimate.error.message}`,
      ];
}

/** The unverified listing rule, and what it asks of a processor with this supply cap. */
function listingNotes(supplyCap: bigint): string[] {
  const rule = `TapeOut's app reportedly lists an X Layer processor only once its supply cap is at least ${GROUPED.format(MIN_LISTED_SUPPLY_CAP)} and at least 1 transistor has been minted on it, a rule read from TapeOut's client code that GateQuest has not verified.`;
  return [
    supplyCap >= MIN_LISTED_SUPPLY_CAP
      ? `${rule} Mint at least 1 transistor on the new processor once it exists.`
      : `${rule} With a supply cap below ${GROUPED.format(MIN_LISTED_SUPPLY_CAP)}, it would not be listed there.`,
  ];
}

function issueCreateQuote(quote: CreateProcessorQuote): CreateProcessorQuote {
  deepFreeze(quote);
  issuedCreateQuotes.add(quote);
  return quote;
}

// --------------------------------------------------------------------- processor: the confirmation

export interface ConfirmCreateProcessorOptions {
  /** Hash the wallet returned for createProcessorTransaction(quote). */
  txHash: Hex;
  /** The ready quote the transaction was built from. */
  quote: CreateProcessorQuote;
  rpcUrls?: readonly string[];
  /** Accepts a loopback or private-network endpoint; the quote must have been taken through one too. */
  allowLocalFork?: boolean;
  /** How long to wait for a receipt, in milliseconds. A poll still in flight at the deadline is cut off. */
  timeoutMs?: number;
  /** Stops the wait (the result is then PENDING) or the reads after the receipt (they then fail). */
  signal?: AbortSignal;
}

export type ProcessorCheckId =
  | "transaction"
  | "implementation"
  | "event"
  | "registration"
  | "code"
  | "terms";

export interface ProcessorCheck {
  id: ProcessorCheckId;
  outcome: "pass" | "fail";
  /** Plain copy: what was compared, and what the chain returned. */
  detail: string;
}

/**
 * No receipt yet: the transaction was not mined within timeoutMs, no RPC answered, or the caller
 * cancelled. It may still be mined, so the user is told not to send it again.
 */
export interface PendingProcessor {
  status: "PENDING";
  network: ChainNetwork;
  txHash: Hex;
  /** Plain copy: why it is not confirmed yet, and that it must not be sent a second time. */
  reason: string;
  /** Why there is no receipt: the caller stopped waiting, it was not mined in time, or nobody answered. */
  cause: PendingCause;
}

interface MinedCall {
  network: ChainNetwork;
  txHash: Hex;
  blockNumber: bigint;
  gasUsed: bigint;
  effectiveGasPrice: bigint;
  /**
   * What the transaction cost its sender in wei: the value it carried when it succeeded (a revert
   * keeps it), gas, and the L1 data and operator fees its receipt reports. Null when the
   * transaction could not be read back, or the operator fee could not be priced; confirming again
   * fills it in.
   */
  feePaidWei: bigint | null;
}

export interface FailedProcessor extends MinedCall {
  status: "PROCESSOR_FAILED";
  circuits: null;
  transistors: null;
  creator: null;
  /**
   * The receipt says the transaction reverted, so the deploy fee it carried stayed in the wallet.
   * False when it went through but the factory created no processor in it.
   */
  reverted: boolean;
  /** Plain copy: why no processor was created. */
  reason: string;
  /** The revert, classified, when replaying the transaction reproduced it. */
  error: ChainErrorExplanation | null;
}

export interface CreatedProcessor extends MinedCall {
  /**
   * PROCESSOR_VERIFIED: every check passed. PROCESSOR_UNVERIFIED: the factory created a processor
   * in this transaction, but a check failed; when a read failed, confirming again can verify it.
   */
  status: "PROCESSOR_VERIFIED" | "PROCESSOR_UNVERIFIED";
  /** From the factory's CPUCreated event. */
  circuits: Address;
  transistors: Address;
  creator: Address;
  checks: ProcessorCheck[];
  /**
   * What the factory credited back to factory.owed(from) in this transaction's block: anything paid
   * above the deployFee in effect, which factory.withdraw() pays out. Null when it was not read.
   */
  creditedWei: bigint | null;
}

export type ProcessorConfirmation =
  | PendingProcessor
  | FailedProcessor
  | CreatedProcessor;

interface CpuCreatedEvent extends ProcessorAddresses {
  creator: Address;
  name: string;
  supply: bigint;
  mintPrice: bigint;
}

/**
 * Waits for the receipt of `txHash`, then checks the new processor against the quote, reading at
 * the receipt's block: the transaction itself, the implementations it ran under, the factory's
 * CPUCreated event (logs from any other address are ignored), the factory's registration of the
 * new processor and how its two contracts name each other, both contracts' code, and the terms
 * read back. Once a receipt exists it never rejects: a read that fails becomes a failed check.
 * Calling it again re-runs every check.
 */
export async function confirmCreateProcessor(
  options: ConfirmCreateProcessorOptions,
): Promise<ProcessorConfirmation> {
  const { quote, signal, txHash } = options;
  assertTxHash(txHash);
  if (!quote.ready || quote.deployFee === null) {
    throw new RangeError(
      "confirmCreateProcessor needs the ready quote the transaction was built from",
    );
  }
  const timeoutMs = confirmTimeout(options.timeoutMs);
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
    CREATE_REVERT_WORDS.subject,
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
  return confirmCreated(
    session,
    quote,
    quote.deployFee,
    txHash,
    waited.receipt,
  );
}

async function confirmCreated(
  session: ChainSession,
  quote: CreateProcessorQuote,
  deployFee: bigint,
  txHash: Hex,
  receipt: MinedReceipt,
): Promise<FailedProcessor | CreatedProcessor> {
  const quoted: QuotedCall = {
    from: quote.from,
    to: quote.factory,
    data: createCalldata(quote.terms),
    value: deployFee,
  };
  const { transaction, charged } = await readMined(session, txHash, receipt);
  const mined: MinedCall = {
    network: session.network,
    txHash,
    blockNumber: receipt.blockNumber,
    gasUsed: receipt.gasUsed,
    effectiveGasPrice: receipt.effectiveGasPrice,
    feePaidWei: feePaid(receipt, transaction, charged),
  };
  const failed = {
    ...mined,
    status: "PROCESSOR_FAILED",
    circuits: null,
    transistors: null,
    creator: null,
  } as const;
  if (!receipt.succeeded) {
    return {
      ...failed,
      reverted: true,
      ...(await revertVerdict(
        session,
        txHash,
        transaction,
        receipt,
        (sent) => quotedCallProblems(quoted, CREATE_CALL_WORDS, sent),
        CREATE_REVERT_WORDS,
      )),
    };
  }

  const events = cpuCreatedEvents(receipt.logs);
  const created =
    events.find((event) => sameAddress(event.creator, quote.from)) ?? events[0];
  if (created === undefined) {
    return {
      ...failed,
      reverted: false,
      reason:
        "The transaction went through, but the TapeOut factory created no processor in it, so it is not the processor creation this quote prepared.",
      error: null,
    };
  }

  const [credit, implementation, registration, code, terms] = await Promise.all(
    [
      settle(factoryCredit(session.request, quote.from, receipt.blockNumber)),
      pinsAt(session, receipt.blockNumber),
      registrationCheck(session, created, receipt.blockNumber),
      codeCheck(session, created, receipt.blockNumber),
      termsCheck(session, quote, created, receipt.blockNumber),
    ],
  );
  const creditedWei = credit.ok ? credit.value : null;
  const checks: ProcessorCheck[] = [
    createTransactionCheck(
      quoted,
      txHash,
      transaction,
      creditedWei,
      session.network,
    ),
    implementation,
    eventCheck(quote, events, created),
    registration,
    code,
    terms,
  ];
  return {
    ...mined,
    status: checks.every((check) => check.outcome === "pass")
      ? "PROCESSOR_VERIFIED"
      : "PROCESSOR_UNVERIFIED",
    circuits: created.circuits,
    transistors: created.transistors,
    creator: created.creator,
    checks,
    creditedWei,
  };
}

/** CPUCreated events from the factory. Logs from any other address, look-alikes included, are ignored. */
function cpuCreatedEvents(logs: readonly ReceiptLog[]): CpuCreatedEvent[] {
  return logs.flatMap((log) => {
    if (!sameAddress(log.address, X_LAYER.factory)) return [];
    const event = decodeLog(factoryAbi, log);
    return event?.eventName === "CPUCreated" ? [{ ...event.args }] : [];
  });
}

/** owed(from) on the factory at `block`, less what it was the block before. */
async function factoryCredit(
  request: ChainSession["request"],
  from: Address,
  block: bigint,
): Promise<bigint> {
  const owedAt = (tag: BlockTag): Promise<bigint> =>
    callView(
      request,
      X_LAYER.factory,
      encodeFunctionData({
        abi: factoryAbi,
        functionName: "owed",
        args: [from],
      }),
      "owed",
      (result) =>
        decodeFunctionResult({
          abi: factoryAbi,
          functionName: "owed",
          data: result,
        }),
      tag,
    );
  const [before, after] = await Promise.all([
    owedAt(numberToHex(block - 1n)),
    owedAt(numberToHex(block)),
  ]);
  return after - before;
}

function createTransactionCheck(
  quoted: QuotedCall,
  txHash: Hex,
  transaction: Settled<MinedTransaction>,
  creditedWei: bigint | null,
  network: ChainNetwork,
): ProcessorCheck {
  if (!transaction.ok) {
    return {
      id: "transaction",
      outcome: "fail",
      detail: `Transaction ${shortHash(txHash)} could not be read back, so it was not compared with the quote: ${readFailure(transaction.error, network)}`,
    };
  }
  const problems = quotedCallProblems(
    quoted,
    CREATE_CALL_WORDS,
    transaction.value,
  );
  if (problems.length > 0) {
    return {
      id: "transaction",
      outcome: "fail",
      detail: `The mined transaction is not the quoted one: ${problems.join("; ")}.`,
    };
  }
  const credit =
    creditedWei !== null && creditedWei > 0n
      ? ` The deploy fee had dropped by then, so the factory credited ${okbWords(creditedWei)} of it back to the wallet, which the factory's withdraw function pays out.`
      : "";
  return {
    id: "transaction",
    outcome: "pass",
    detail: `${shortAddress(quoted.from)} sent the quoted createCPU call to the TapeOut factory with the quoted deploy fee, ${okbWords(quoted.value)}.${credit}`,
  };
}

/** The implementation pins at the receipt's block: what createCPU ran under. */
async function pinsAt(
  { network, request }: ChainSession,
  block: bigint,
): Promise<ProcessorCheck> {
  const read = await settle(readPins(request, numberToHex(block)));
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
  const differences = pinDifferences(read.value);
  return differences.length === 0
    ? {
        id: "implementation",
        outcome: "pass",
        detail: `At block ${blockWords(block)}, TapeOut's factory and both beacons run the code GateQuest reviewed.`,
      }
    : {
        id: "implementation",
        outcome: "fail",
        detail: `At block ${blockWords(block)}, TapeOut's contracts are not the ones GateQuest reviewed: ${differences.join("; ")}.`,
      };
}

function eventCheck(
  quote: CreateProcessorQuote,
  events: readonly CpuCreatedEvent[],
  created: CpuCreatedEvent,
): ProcessorCheck {
  const { terms } = quote;
  const problems = [
    events.length === 1
      ? undefined
      : `the factory emitted ${events.length} CPUCreated events where one was expected`,
    sameAddress(created.creator, quote.from)
      ? undefined
      : `CPUCreated names ${created.creator} as the creator, not the quoted wallet ${quote.from}`,
    created.name === terms.name
      ? undefined
      : `CPUCreated names the processor "${created.name}", not "${terms.name}"`,
    created.supply === terms.supplyCap
      ? undefined
      : `CPUCreated reports a supply of ${GROUPED.format(created.supply)}, not ${GROUPED.format(terms.supplyCap)}`,
    created.mintPrice === terms.mintPrice
      ? undefined
      : `CPUCreated reports a mint price of ${okbWords(created.mintPrice)}, not ${okbWords(terms.mintPrice)}`,
  ].filter((problem) => problem !== undefined);
  if (problems.length > 0) {
    return {
      id: "event",
      outcome: "fail",
      detail: `The factory's CPUCreated event does not match the quote: ${problems.join("; ")}.`,
    };
  }
  const { predicted } = quote;
  const moved =
    predicted !== null && !sameAddress(predicted.circuits, created.circuits)
      ? ` The dry run had predicted ${shortAddress(predicted.circuits)}, so another processor was created first.`
      : "";
  return {
    id: "event",
    outcome: "pass",
    detail: `The TapeOut factory emitted CPUCreated for processor ${shortAddress(created.circuits)} with transistors ${shortAddress(created.transistors)}, created by ${shortAddress(created.creator)} as "${created.name}" with a supply of ${GROUPED.format(created.supply)} at ${okbWords(created.mintPrice)} each.${moved}`,
  };
}

/** factory.isCPU of the new processor, and its two contracts naming each other, at `block`. */
async function registrationCheck(
  { network, request }: ChainSession,
  created: ProcessorAddresses,
  block: bigint,
): Promise<ProcessorCheck> {
  const tag = numberToHex(block);
  const read = await settle(
    Promise.all([
      isCpuAt(request, created.circuits, tag),
      circuitsTransistors(request, created.circuits, tag),
      transistorsCircuits(request, created.transistors, tag),
    ]),
  );
  if (!read.ok) {
    return {
      id: "registration",
      outcome: "fail",
      detail: unreadDetail(
        `The registration of ${shortAddress(created.circuits)}`,
        read.error,
        block,
        network,
      ),
    };
  }
  const [registered, namedTransistors, namedCircuits] = read.value;
  const problems = [
    registered
      ? undefined
      : `the factory does not list ${created.circuits} as a processor`,
    sameAddress(namedTransistors, created.transistors)
      ? undefined
      : `the processor names transistors ${namedTransistors}, not ${created.transistors}`,
    sameAddress(namedCircuits, created.circuits)
      ? undefined
      : `the transistors contract names processor ${namedCircuits}, not ${created.circuits}`,
  ].filter((problem) => problem !== undefined);
  return problems.length === 0
    ? {
        id: "registration",
        outcome: "pass",
        detail: `At block ${blockWords(block)}, the TapeOut factory lists ${shortAddress(created.circuits)} as a processor, and it and transistors ${shortAddress(created.transistors)} name each other.`,
      }
    : {
        id: "registration",
        outcome: "fail",
        detail: `At block ${blockWords(block)}, ${problems.join("; ")}.`,
      };
}

/** Both new proxies' runtime code against the pinned proxy code hashes, at `block`. */
async function codeCheck(
  { network, request }: ChainSession,
  created: ProcessorAddresses,
  block: bigint,
): Promise<ProcessorCheck> {
  const tag = numberToHex(block);
  const read = await settle(
    Promise.all([
      readCodeHash(request, created.circuits, tag),
      readCodeHash(request, created.transistors, tag),
    ]),
  );
  if (!read.ok) {
    return {
      id: "code",
      outcome: "fail",
      detail: unreadDetail(
        "The new contracts' code",
        read.error,
        block,
        network,
      ),
    };
  }
  const [circuitsHash, transistorsHash] = read.value;
  const problems = [
    sameHex(circuitsHash, PINNED_PROCESSOR_CODE_HASH)
      ? undefined
      : `processor ${created.circuits} has code hash ${circuitsHash}, not ${PINNED_PROCESSOR_CODE_HASH}`,
    sameHex(transistorsHash, PINNED_TRANSISTORS_PROXY_CODE_HASH)
      ? undefined
      : `transistors ${created.transistors} has code hash ${transistorsHash}, not ${PINNED_TRANSISTORS_PROXY_CODE_HASH}`,
  ].filter((problem) => problem !== undefined);
  return problems.length === 0
    ? {
        id: "code",
        outcome: "pass",
        detail: `At block ${blockWords(block)}, processor ${shortAddress(created.circuits)} and transistors ${shortAddress(created.transistors)} run the proxy code GateQuest reviewed.`,
      }
    : {
        id: "code",
        outcome: "fail",
        detail: `At block ${blockWords(block)}, the new contracts are not the proxies GateQuest reviewed: ${problems.join("; ")}.`,
      };
}

/** name() and symbol() of the processor, creator(), supplyCap(), mintPrice() and story() of its transistors. */
async function termsCheck(
  { network, request }: ChainSession,
  quote: CreateProcessorQuote,
  created: ProcessorAddresses,
  block: bigint,
): Promise<ProcessorCheck> {
  const tag = numberToHex(block);
  const read = await settle(
    Promise.all([
      processorString(request, created.circuits, "name", tag),
      processorString(request, created.circuits, "symbol", tag),
      callView(
        request,
        created.transistors,
        encodeFunctionData({ abi: transistorsAbi, functionName: "creator" }),
        "creator",
        (result) =>
          decodeFunctionResult({
            abi: transistorsAbi,
            functionName: "creator",
            data: result,
          }),
        tag,
      ),
      uintView(request, created.transistors, "supplyCap", tag),
      uintView(request, created.transistors, "mintPrice", tag),
      transistorsString(request, created.transistors, "story", tag),
    ]),
  );
  if (!read.ok) {
    return {
      id: "terms",
      outcome: "fail",
      detail: unreadDetail(
        `The terms of ${shortAddress(created.circuits)}`,
        read.error,
        block,
        network,
      ),
    };
  }
  const [name, symbol, creator, supplyCap, mintPrice, story] = read.value;
  const { terms } = quote;
  const problems = [
    name === terms.name
      ? undefined
      : `its name reads back as "${name}", not "${terms.name}"`,
    symbol === terms.symbol
      ? undefined
      : `its symbol reads back as "${symbol}", not "${terms.symbol}"`,
    sameAddress(creator, quote.from)
      ? undefined
      : `its creator reads back as ${creator}, not the quoted wallet ${quote.from}`,
    supplyCap === terms.supplyCap
      ? undefined
      : `its supply cap reads back as ${GROUPED.format(supplyCap)}, not ${GROUPED.format(terms.supplyCap)}`,
    mintPrice === terms.mintPrice
      ? undefined
      : `the mint price reads back as ${okbWords(mintPrice)}, not ${okbWords(terms.mintPrice)}`,
    story === terms.story
      ? undefined
      : "its story does not read back as the quoted one",
  ].filter((problem) => problem !== undefined);
  return problems.length === 0
    ? {
        id: "terms",
        outcome: "pass",
        detail: `At block ${blockWords(block)}, the processor reads back as "${name}" (${symbol}), created by ${shortAddress(creator)}, with a supply cap of ${GROUPED.format(supplyCap)}, a mint price of ${okbWords(mintPrice)} and the quoted story.`,
      }
    : {
        id: "terms",
        outcome: "fail",
        detail: `At block ${blockWords(block)}, the processor does not read back as quoted: ${problems.join("; ")}.`,
      };
}

// ---------------------------------------------------------------------------------- mint: the quote

/** A transistors contract's token ids: 0 is NAND, 1 is LATCH (the NAND() and LATCH() constants). */
export type TransistorId = 0 | 1;

export interface QuoteMintTransistorsOptions {
  /** A processor's transistors contract, as the processor's transistors() names it. */
  transistors: Address;
  id: TransistorId;
  /** How many to mint; at least 1. */
  amount: bigint;
  /** The wallet that will sign and receive them. The dry run runs as this address. */
  from: Address;
  rpcUrls?: readonly string[];
  allowLocalFork?: boolean;
  signal?: AbortSignal;
}

/**
 * Everything checked before a mint is signed. Like every quote it is frozen data. Nothing is read
 * from a transistors contract whose code is not the pinned proxy, or that does not belong to a
 * processor the factory registered; those fields are then null.
 */
export interface MintQuote {
  chainId: typeof X_LAYER.chainId;
  network: ChainNetwork;
  issuedAt: number;
  blockNumber: bigint;
  transistors: Address;
  /** keccak256 of the contract's runtime code, which must be PINNED_TRANSISTORS_PROXY_CODE_HASH; null when not read. */
  transistorsCodeHash: Hex | null;
  /** circuits() of the transistors contract: the processor it belongs to; null when not read. */
  cpu: Address | null;
  /** factory.isCPU(cpu); false when it was not read. */
  registered: boolean;
  /** The processor's transistors() names this contract back; false when it was not read. */
  paired: boolean;
  /** cpuName() of the transistors contract. Names are free text that anyone can copy. */
  cpuName: string | null;
  from: Address;
  id: TransistorId;
  amount: bigint;
  /** Wei per transistor, owed to the processor's creator. */
  mintPrice: bigint | null;
  /** The flat fee every mint call pays, whatever the amount. */
  protocolFee: bigint | null;
  supplyCap: bigint | null;
  /** Transistors minted on the processor so far, NAND and LATCH together. */
  minted: bigint | null;
  /** balanceOf(from, id) when the quote was taken. */
  held: bigint | null;
  /**
   * amount × mintPrice + protocolFee, which mintTransactionFrom sends exactly. mint reverts below
   * it and credits anything above it to owed(from).
   */
  value: bigint | null;
  /** Why the dry run failed; null when it passed or did not run. */
  dryRunError: ChainErrorExplanation | null;
  gasLimit: bigint | null;
  gasPrice: bigint;
  /** An estimate, not a bound: value + gasLimit × gasPrice at the quoted gas price. */
  maxCostWei: bigint | null;
  implementation: ImplementationCheck;
  ready: boolean;
  blockers: string[];
}

/** Quotes quoteMintTransistors produced. mintTransactionFrom takes no other object. */
const issuedMintQuotes = new WeakSet<MintQuote>();

interface MintReads {
  codeHash: Hex;
  cpu: Address | null;
  registered: boolean;
  /** What the processor's transistors() names; null when not read. */
  named: Address | null;
  /** Read only for a pinned, registered and paired transistors contract. */
  details: {
    cpuName: string;
    mintPrice: bigint;
    protocolFee: bigint;
    supplyCap: bigint;
    minted: bigint;
    held: bigint;
    value: bigint;
    dryRun: Simulation<true>;
    estimate: Simulation<bigint>;
  } | null;
}

/**
 * Reads and dry-runs everything a mint of `amount` transistors of `id` on `transistors` by `from`
 * depends on, and says whether it is ready to sign. Chain facts that block it become `blockers`; a
 * read that no RPC answers rejects with a TapeoutChainError instead.
 */
export async function quoteMintTransistors(
  options: QuoteMintTransistorsOptions,
): Promise<MintQuote> {
  const transistors = checksummed(options.transistors, "transistors");
  const from = checksummed(options.from, "from");
  const { id, amount } = options;
  if (id !== 0 && id !== 1) {
    throw new RangeError(`id must be 0 (NAND) or 1 (LATCH), got ${String(id)}`);
  }
  if (typeof amount !== "bigint" || amount < 1n || amount > MAX_UINT256) {
    throw new RangeError(
      `amount must be a bigint from 1 to 2^256 - 1, got ${String(amount)}`,
    );
  }
  const session = createChainSession({
    rpcUrls: options.rpcUrls,
    allowLocalFork: options.allowLocalFork,
    signal: options.signal,
  });
  const { network, request } = session;

  const issuedAt = Date.now();
  const blockNumber = await session.reader.getBlockNumber();
  // Settled, so that when the pins differ, reads that broke under the new code cannot hide that.
  const [pins, gasPrice, reads] = await Promise.allSettled([
    readPins(request, "latest"),
    request("eth_gasPrice", []).then((price) =>
      quantity(price, "eth_gasPrice"),
    ),
    readMintTerms(session, transistors, from, id, amount),
  ]);
  const implementation = pinCheck(settledValue(pins));
  const basics = {
    chainId: X_LAYER.chainId,
    network,
    issuedAt,
    blockNumber,
    transistors,
    from,
    id,
    amount,
    gasPrice: settledValue(gasPrice),
    implementation,
  };
  const unread = {
    transistorsCodeHash: null,
    cpu: null,
    registered: false,
    paired: false,
    cpuName: null,
    mintPrice: null,
    protocolFee: null,
    supplyCap: null,
    minted: null,
    held: null,
    value: null,
    dryRunError: null,
    gasLimit: null,
    maxCostWei: null,
  };
  if (!implementation.ok) {
    return issueMintQuote({
      ...basics,
      ...unread,
      ready: false,
      blockers: [pinsChangedBlocker(network, implementation.actual, "Minting")],
    });
  }
  const read = settledValue(reads);
  const details = read.details;
  const gasLimit =
    details?.dryRun.ok === true && details.estimate.ok
      ? withMargin(details.estimate.value)
      : null;
  const facts = {
    ...basics,
    ...unread,
    transistorsCodeHash: read.codeHash,
    cpu: read.cpu,
    registered: read.registered,
    paired: read.named !== null && sameAddress(read.named, transistors),
    cpuName: details?.cpuName ?? null,
    mintPrice: details?.mintPrice ?? null,
    protocolFee: details?.protocolFee ?? null,
    supplyCap: details?.supplyCap ?? null,
    minted: details?.minted ?? null,
    held: details?.held ?? null,
    value: details?.value ?? null,
    dryRunError:
      details !== null && !details.dryRun.ok ? details.dryRun.error : null,
    gasLimit,
    maxCostWei:
      details !== null && gasLimit !== null
        ? details.value + gasLimit * basics.gasPrice
        : null,
  };
  const blockers = mintBlockers(facts, read, details);
  return issueMintQuote({
    ...facts,
    ready: blockers.length === 0,
    blockers,
  });
}

/**
 * The mint transaction a ready quote describes, for the quoted wallet to send, carrying exactly the
 * quoted value. Throws RangeError for a quote that is not ready, is older than QUOTE_MAX_AGE_MS, or
 * is not one quoteMintTransistors returned.
 */
export function mintTransactionFrom(quote: MintQuote): WalletTransaction {
  if (!issuedMintQuotes.has(quote)) {
    throw new RangeError(
      "mintTransactionFrom takes a quote exactly as quoteMintTransistors returned it. Quote again instead of building or changing one.",
    );
  }
  if (!quote.ready || quote.value === null || quote.gasLimit === null) {
    throw new RangeError(
      `This mint is not ready to sign: ${quote.blockers.join(" ")}`,
    );
  }
  assertFreshQuote(quote.issuedAt);
  return Object.freeze({
    chainId: X_LAYER.chainId,
    from: quote.from,
    to: quote.transistors,
    data: mintCalldata(quote.id, quote.amount),
    value: quote.value,
    gas: quote.gasLimit,
  });
}

/**
 * The transistors contract's code, the processor it names and whether the factory registered that
 * processor and it names the contract back; and only when all of that holds, the mint's terms, the
 * wallet's balance, the dry run and the gas estimate.
 */
async function readMintTerms(
  session: ChainSession,
  transistors: Address,
  from: Address,
  id: TransistorId,
  amount: bigint,
): Promise<MintReads> {
  const { network, reader, request } = session;
  const codeHash = await readCodeHash(request, transistors, "latest");
  const none = { cpu: null, registered: false, named: null, details: null };
  if (!sameHex(codeHash, PINNED_TRANSISTORS_PROXY_CODE_HASH)) {
    return { codeHash, ...none };
  }
  const cpu = await transistorsCircuits(request, transistors, "latest");
  const registered = await reader.isRegisteredCpu(cpu);
  if (!registered) return { codeHash, ...none, cpu };
  const named = await circuitsTransistors(request, cpu, "latest");
  if (!sameAddress(named, transistors)) {
    return { codeHash, ...none, cpu, registered, named };
  }
  const [cpuName, mintPrice, protocolFee, supplyCap, minted, held] =
    await Promise.all([
      transistorsString(request, transistors, "cpuName", "latest"),
      uintView(request, transistors, "mintPrice", "latest"),
      uintView(request, transistors, "protocolFee", "latest"),
      uintView(request, transistors, "supplyCap", "latest"),
      uintView(request, transistors, "minted", "latest"),
      transistorBalance(request, transistors, from, BigInt(id)),
    ]);
  const value = amount * mintPrice + protocolFee;
  const call = {
    from,
    to: transistors,
    data: mintCalldata(id, amount),
    value: numberToHex(value),
  };
  const overrides = {
    [from]: { balance: numberToHex(value + DRY_RUN_HEADROOM_WEI) },
  };
  const [dryRun, estimate] = await Promise.all([
    simulate(
      () => request("eth_call", [call, "latest", overrides]),
      (): true => true,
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
    cpu,
    registered,
    named,
    details: {
      cpuName,
      mintPrice,
      protocolFee,
      supplyCap,
      minted,
      held,
      value,
      dryRun,
      estimate,
    },
  };
}

/**
 * One line of copy per reason a mint quote is not ready. A dry run that reverts on the supply cap
 * the quote already explains is not repeated.
 */
function mintBlockers(
  quote: Omit<MintQuote, "ready" | "blockers">,
  read: MintReads,
  details: MintReads["details"],
): string[] {
  const contract = shortAddress(quote.transistors);
  const refuse = "so GateQuest won't send a mint to it.";
  if (!sameHex(read.codeHash, PINNED_TRANSISTORS_PROXY_CODE_HASH)) {
    return [
      `${contract} is not a TapeOut transistors contract: its code is not the proxy GateQuest reviewed (code hash ${read.codeHash}, not ${PINNED_TRANSISTORS_PROXY_CODE_HASH}), ${refuse}`,
    ];
  }
  if (read.cpu === null || !read.registered) {
    const owner =
      read.cpu === null ? "a processor" : `processor ${shortAddress(read.cpu)}`;
    return [
      `${contract} says it belongs to ${owner}, which the TapeOut factory has not registered, ${refuse}`,
    ];
  }
  if (details === null) {
    return [
      `${contract} is not the transistors contract of processor ${shortAddress(read.cpu)}, which names ${read.named === null ? "another one" : shortAddress(read.named)}, ${refuse}`,
    ];
  }
  const blockers: string[] = [];
  const left = details.supplyCap - details.minted;
  if (left < quote.amount) {
    blockers.push(
      left <= 0n
        ? `All ${transistorCount(details.supplyCap)} of processor ${shortAddress(read.cpu)} have been minted, so none can be minted there.`
        : `Processor ${shortAddress(read.cpu)} has ${transistorCount(left)} left to mint, fewer than the ${GROUPED.format(quote.amount)} asked for.`,
    );
  }
  const explained =
    !details.dryRun.ok &&
    details.dryRun.error.code === "SUPPLY_CAP" &&
    blockers.length > 0;
  if (!explained) {
    blockers.push(...simulationBlockers(details, quote.network, "this mint"));
  }
  return blockers;
}

function issueMintQuote(quote: MintQuote): MintQuote {
  deepFreeze(quote);
  issuedMintQuotes.add(quote);
  return quote;
}

// --------------------------------------------------------------------------- mint: the confirmation

export interface ConfirmMintOptions {
  /** Hash the wallet returned for mintTransactionFrom(quote). */
  txHash: Hex;
  /** The ready quote the transaction was built from. */
  quote: MintQuote;
  rpcUrls?: readonly string[];
  allowLocalFork?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export type MintCheckId =
  | "transaction"
  | "implementation"
  | "events"
  | "balance";

export interface MintCheck {
  id: MintCheckId;
  outcome: "pass" | "fail";
  /** Plain copy: what was compared, and what the chain returned. */
  detail: string;
}

/** No receipt yet. It may still be mined, so the user is told not to send it again. */
export interface PendingMint {
  status: "PENDING";
  network: ChainNetwork;
  txHash: Hex;
  reason: string;
  /** Why there is no receipt: the caller stopped waiting, it was not mined in time, or nobody answered. */
  cause: PendingCause;
}

export interface FailedMint extends MinedCall {
  status: "MINT_FAILED";
  /**
   * The receipt says the transaction reverted, so the payment it carried stayed in the wallet.
   * False when it went through but the transistors contract minted nothing in it.
   */
  reverted: boolean;
  /** Plain copy: why nothing was minted. */
  reason: string;
  error: ChainErrorExplanation | null;
}

export interface MintedTransistors extends MinedCall {
  /**
   * MINT_VERIFIED: every check passed. MINT_UNVERIFIED: the transistors contract minted in this
   * transaction, but a check failed; when a read failed, confirming again can verify it.
   */
  status: "MINT_VERIFIED" | "MINT_UNVERIFIED";
  transistors: Address;
  id: TransistorId;
  amount: bigint;
  /** balanceOf(from, id) at the receipt's block; null when it could not be read. */
  balance: bigint | null;
  checks: MintCheck[];
}

export type MintConfirmation = PendingMint | FailedMint | MintedTransistors;

interface MintedEvent {
  to: Address;
  id: bigint;
  amount: bigint;
  paid: bigint;
}

interface TransferSingleEvent {
  operator: Address;
  from: Address;
  to: Address;
  id: bigint;
  value: bigint;
}

/**
 * Waits for the receipt of `txHash`, then checks the mint against the quote, reading at the
 * receipt's block: the transaction itself, the implementations and the transistors contract's code
 * it ran under, its Minted and TransferSingle events (logs from any other address are ignored), and
 * the wallet's balance, which must have grown by exactly the amount in that block. Once a receipt
 * exists it never rejects: a read that fails becomes a failed check.
 */
export async function confirmMint(
  options: ConfirmMintOptions,
): Promise<MintConfirmation> {
  const { quote, signal, txHash } = options;
  assertTxHash(txHash);
  if (!quote.ready || quote.value === null) {
    throw new RangeError(
      "confirmMint needs the ready quote the transaction was built from",
    );
  }
  const timeoutMs = confirmTimeout(options.timeoutMs);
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
    MINT_REVERT_WORDS.subject,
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
  return confirmMinted(session, quote, quote.value, txHash, waited.receipt);
}

async function confirmMinted(
  session: ChainSession,
  quote: MintQuote,
  value: bigint,
  txHash: Hex,
  receipt: MinedReceipt,
): Promise<FailedMint | MintedTransistors> {
  const quoted: QuotedCall = {
    from: quote.from,
    to: quote.transistors,
    data: mintCalldata(quote.id, quote.amount),
    value,
  };
  const { transaction, charged } = await readMined(session, txHash, receipt);
  const mined: MinedCall = {
    network: session.network,
    txHash,
    blockNumber: receipt.blockNumber,
    gasUsed: receipt.gasUsed,
    effectiveGasPrice: receipt.effectiveGasPrice,
    feePaidWei: feePaid(receipt, transaction, charged),
  };
  if (!receipt.succeeded) {
    return {
      ...mined,
      status: "MINT_FAILED",
      reverted: true,
      ...(await revertVerdict(
        session,
        txHash,
        transaction,
        receipt,
        (sent) => quotedCallProblems(quoted, MINT_CALL_WORDS, sent),
        MINT_REVERT_WORDS,
      )),
    };
  }
  const events = mintEvents(receipt.logs, quote.transistors);
  if (events.minted.length === 0) {
    return {
      ...mined,
      status: "MINT_FAILED",
      reverted: false,
      reason: `The transaction went through, but transistors contract ${shortAddress(quote.transistors)} minted nothing in it, so it is not the mint this quote prepared.`,
      error: null,
    };
  }

  const [implementation, balance] = await Promise.all([
    mintImplementationCheck(session, quote.transistors, receipt.blockNumber),
    balanceCheck(session, quote, receipt.blockNumber),
  ]);
  const checks: MintCheck[] = [
    mintTransactionCheck(quoted, txHash, transaction, session.network),
    implementation,
    mintEventsCheck(quote, value, events),
    balance.check,
  ];
  return {
    ...mined,
    status: checks.every((check) => check.outcome === "pass")
      ? "MINT_VERIFIED"
      : "MINT_UNVERIFIED",
    transistors: quote.transistors,
    id: quote.id,
    amount: quote.amount,
    balance: balance.after,
    checks,
  };
}

/** Minted and TransferSingle events from the transistors contract; logs from any other address are ignored. */
function mintEvents(
  logs: readonly ReceiptLog[],
  transistors: Address,
): { minted: MintedEvent[]; transfers: TransferSingleEvent[] } {
  const minted: MintedEvent[] = [];
  const transfers: TransferSingleEvent[] = [];
  for (const log of logs) {
    if (!sameAddress(log.address, transistors)) continue;
    const event = decodeLog(transistorsAbi, log);
    if (event?.eventName === "Minted") minted.push({ ...event.args });
    else if (event?.eventName === "TransferSingle") {
      transfers.push({ ...event.args });
    }
  }
  return { minted, transfers };
}

function mintTransactionCheck(
  quoted: QuotedCall,
  txHash: Hex,
  transaction: Settled<MinedTransaction>,
  network: ChainNetwork,
): MintCheck {
  if (!transaction.ok) {
    return {
      id: "transaction",
      outcome: "fail",
      detail: `Transaction ${shortHash(txHash)} could not be read back, so it was not compared with the quote: ${readFailure(transaction.error, network)}`,
    };
  }
  const problems = quotedCallProblems(
    quoted,
    MINT_CALL_WORDS,
    transaction.value,
  );
  return problems.length === 0
    ? {
        id: "transaction",
        outcome: "pass",
        detail: `${shortAddress(quoted.from)} sent the quoted mint call to transistors ${shortAddress(quoted.to)} with exactly the quoted ${okbWords(quoted.value)}.`,
      }
    : {
        id: "transaction",
        outcome: "fail",
        detail: `The mined transaction is not the quoted one: ${problems.join("; ")}.`,
      };
}

/** The implementation pins and the transistors contract's code at the receipt's block. */
async function mintImplementationCheck(
  { network, request }: ChainSession,
  transistors: Address,
  block: bigint,
): Promise<MintCheck> {
  const tag = numberToHex(block);
  const read = await settle(
    Promise.all([
      readPins(request, tag),
      readCodeHash(request, transistors, tag),
    ]),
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
    sameHex(codeHash, PINNED_TRANSISTORS_PROXY_CODE_HASH)
      ? undefined
      : `transistors ${transistors} has code hash ${codeHash}, not ${PINNED_TRANSISTORS_PROXY_CODE_HASH}`,
  ].filter((difference) => difference !== undefined);
  return differences.length === 0
    ? {
        id: "implementation",
        outcome: "pass",
        detail: `At block ${blockWords(block)}, TapeOut's factory, both beacons and transistors ${shortAddress(transistors)} run the code GateQuest reviewed.`,
      }
    : {
        id: "implementation",
        outcome: "fail",
        detail: `At block ${blockWords(block)}, TapeOut's contracts are not the ones GateQuest reviewed: ${differences.join("; ")}.`,
      };
}

function mintEventsCheck(
  quote: MintQuote,
  value: bigint,
  events: { minted: MintedEvent[]; transfers: TransferSingleEvent[] },
): MintCheck {
  const id = BigInt(quote.id);
  const [minted] = events.minted;
  const transferred = events.transfers.some(
    (transfer) =>
      sameAddress(transfer.operator, quote.from) &&
      sameAddress(transfer.from, zeroAddress) &&
      sameAddress(transfer.to, quote.from) &&
      transfer.id === id &&
      transfer.value === quote.amount,
  );
  const problems = [
    events.minted.length === 1
      ? undefined
      : `the transistors contract emitted ${events.minted.length} Minted events where one was expected`,
    minted === undefined ||
    (sameAddress(minted.to, quote.from) &&
      minted.id === id &&
      minted.amount === quote.amount &&
      minted.paid === value)
      ? undefined
      : `Minted reports ${minted.amount} of id ${minted.id} to ${minted.to} for ${okbWords(minted.paid)}, where the quote expected ${quote.amount} of id ${id} to ${quote.from} for ${okbWords(value)}`,
    transferred
      ? undefined
      : `no TransferSingle minted ${quote.amount} of id ${id} to ${quote.from}`,
  ].filter((problem) => problem !== undefined);
  return problems.length === 0
    ? {
        id: "events",
        outcome: "pass",
        detail: `Transistors ${shortAddress(quote.transistors)} emitted Minted and TransferSingle for ${counted(quote.amount, transistorWord(quote.id))} to ${shortAddress(quote.from)}, paid ${okbWords(value)}.`,
      }
    : {
        id: "events",
        outcome: "fail",
        detail: `The mint's events do not match the quote: ${problems.join("; ")}.`,
      };
}

/** balanceOf(from, id) at the receipt's block, which must exceed the block before's by exactly the amount. */
async function balanceCheck(
  { network, request }: ChainSession,
  quote: MintQuote,
  block: bigint,
): Promise<{ check: MintCheck; after: bigint | null }> {
  const id = BigInt(quote.id);
  const read = await settle(
    Promise.all([
      transistorBalance(
        request,
        quote.transistors,
        quote.from,
        id,
        numberToHex(block - 1n),
      ),
      transistorBalance(
        request,
        quote.transistors,
        quote.from,
        id,
        numberToHex(block),
      ),
    ]),
  );
  if (!read.ok) {
    return {
      check: {
        id: "balance",
        outcome: "fail",
        detail: unreadDetail(
          `The wallet's ${transistorWord(quote.id)} balance`,
          read.error,
          block,
          network,
        ),
      },
      after: null,
    };
  }
  const [before, after] = read.value;
  const grew = after - before;
  return {
    check:
      grew === quote.amount
        ? {
            id: "balance",
            outcome: "pass",
            detail: `At block ${blockWords(block)}, ${shortAddress(quote.from)} holds ${counted(after, transistorWord(quote.id))} on this processor, ${quote.amount} more than the block before.`,
          }
        : {
            id: "balance",
            outcome: "fail",
            detail: `At block ${blockWords(block)}, ${shortAddress(quote.from)} holds ${counted(after, transistorWord(quote.id))} on this processor, ${grew} more than the block before, where the mint adds ${quote.amount}.`,
          },
    after,
  };
}

// ---------------------------------------------------------------------------------------- helpers

function createCalldata(terms: ProcessorTerms): Hex {
  return encodeFunctionData({
    abi: factoryAbi,
    functionName: "createCPU",
    args: [
      terms.name,
      terms.symbol,
      terms.story,
      terms.supplyCap,
      terms.mintPrice,
    ],
  });
}

function mintCalldata(id: TransistorId, amount: bigint): Hex {
  return encodeFunctionData({
    abi: transistorsAbi,
    functionName: "mint",
    args: [BigInt(id), amount],
  });
}

function readDeployFee(
  request: ChainSession["request"],
  block: BlockTag,
): Promise<bigint> {
  return callView(
    request,
    X_LAYER.factory,
    encodeFunctionData({ abi: factoryAbi, functionName: "deployFee" }),
    "deployFee",
    (result) =>
      decodeFunctionResult({
        abi: factoryAbi,
        functionName: "deployFee",
        data: result,
      }),
    block,
  );
}

function isCpuAt(
  request: ChainSession["request"],
  circuits: Address,
  block: BlockTag,
): Promise<boolean> {
  return callView(
    request,
    X_LAYER.factory,
    encodeFunctionData({
      abi: factoryAbi,
      functionName: "isCPU",
      args: [circuits],
    }),
    "isCPU",
    (result) =>
      decodeFunctionResult({
        abi: factoryAbi,
        functionName: "isCPU",
        data: result,
      }),
    block,
  );
}

/** transistors() of a processor. */
function circuitsTransistors(
  request: ChainSession["request"],
  circuits: Address,
  block: BlockTag,
): Promise<Address> {
  return callView(
    request,
    circuits,
    encodeFunctionData({ abi: circuitsAbi, functionName: "transistors" }),
    "transistors",
    (result) =>
      decodeFunctionResult({
        abi: circuitsAbi,
        functionName: "transistors",
        data: result,
      }),
    block,
  );
}

/** circuits() of a transistors contract: the processor it belongs to. */
function transistorsCircuits(
  request: ChainSession["request"],
  transistors: Address,
  block: BlockTag,
): Promise<Address> {
  return callView(
    request,
    transistors,
    encodeFunctionData({ abi: transistorsAbi, functionName: "circuits" }),
    "circuits",
    (result) =>
      decodeFunctionResult({
        abi: transistorsAbi,
        functionName: "circuits",
        data: result,
      }),
    block,
  );
}

/** A uint256 view without arguments on a transistors contract. */
function uintView(
  request: ChainSession["request"],
  transistors: Address,
  functionName: "mintPrice" | "protocolFee" | "supplyCap" | "minted",
  block: BlockTag,
): Promise<bigint> {
  return callView(
    request,
    transistors,
    encodeFunctionData({ abi: transistorsAbi, functionName }),
    functionName,
    (result) =>
      decodeFunctionResult({ abi: transistorsAbi, functionName, data: result }),
    block,
  );
}

/** name() or symbol() of a processor. */
function processorString(
  request: ChainSession["request"],
  circuits: Address,
  functionName: "name" | "symbol",
  block: BlockTag,
): Promise<string> {
  return callView(
    request,
    circuits,
    encodeFunctionData({ abi: circuitsAbi, functionName }),
    functionName,
    (result) =>
      decodeFunctionResult({ abi: circuitsAbi, functionName, data: result }),
    block,
  );
}

/** story() or cpuName() of a transistors contract. */
function transistorsString(
  request: ChainSession["request"],
  transistors: Address,
  functionName: "story" | "cpuName",
  block: BlockTag,
): Promise<string> {
  return callView(
    request,
    transistors,
    encodeFunctionData({ abi: transistorsAbi, functionName }),
    functionName,
    (result) =>
      decodeFunctionResult({ abi: transistorsAbi, functionName, data: result }),
    block,
  );
}

/** A log decoded with `abi`, or undefined for an event the ABI does not hold. */
function decodeLog<
  const TAbi extends typeof factoryAbi | typeof transistorsAbi,
>(abi: TAbi, log: ReceiptLog): DecodeEventLogReturnType<TAbi> | undefined {
  const [signature, ...args] = log.topics;
  if (signature === undefined) return undefined;
  try {
    return decodeEventLog({
      abi,
      data: log.data,
      topics: [signature, ...args],
      strict: true,
    });
  } catch {
    // A factory or transistors contract also emits events these checks do not read, such as Initialized.
    return undefined;
  }
}

/** "10,000 transistors", "1 transistor". */
function transistorCount(count: bigint): string {
  return `${GROUPED.format(count)} transistor${count === 1n ? "" : "s"}`;
}

function transistorWord(id: TransistorId): string {
  return id === 0 ? "NAND transistor" : "LATCH transistor";
}

function hasControlCharacter(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function assertBigInt(value: bigint, field: string): void {
  if (typeof value !== "bigint") {
    throw new RangeError(`${field} must be a bigint, got ${typeof value}`);
  }
}

function assertWei(value: bigint, field: string): void {
  assertBigInt(value, field);
  if (value < 0n) {
    throw new RangeError(`${field} can't be negative, got ${value}`);
  }
}
