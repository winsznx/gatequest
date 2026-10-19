import { decodeAbiParameters } from "viem";
import type { Hex } from "./types";

export type ChainErrorCode =
  | "RPC_TIMEOUT"
  | "RPC_UNAVAILABLE"
  | "RPC_ERROR"
  | "WRONG_CHAIN"
  | "CIRCUIT_NOT_FOUND"
  | "STATEFUL_EVAL"
  | "REF_PIN_MISMATCH"
  | "REF_NOT_CPU"
  | "TAPEOUT_FEE"
  | "INSUFFICIENT_TRANSISTORS"
  | "USER_REJECTED"
  | "INSUFFICIENT_FUNDS"
  | "ABORTED"
  | "NETLIST_REJECTED"
  | "CLOSURE_TOO_LARGE"
  | "EVAL_TOO_LARGE"
  | "UNKNOWN";

export interface ChainErrorExplanation {
  code: ChainErrorCode;
  /** Plain copy for the UI: what happened and what to do next. */
  message: string;
  /** Whether repeating the same action unchanged can succeed. */
  retryable: boolean;
}

const COPY: Record<ChainErrorCode, { message: string; retryable: boolean }> = {
  RPC_TIMEOUT: {
    message: "Local simulator is ready. X Layer comparison unavailable; retry.",
    retryable: true,
  },
  RPC_UNAVAILABLE: {
    message:
      "X Layer RPC is unreachable right now. The local simulator still works; retry in a moment.",
    retryable: true,
  },
  RPC_ERROR: {
    message:
      "The X Layer RPC node returned an error. The local simulator still works; retry in a moment.",
    retryable: true,
  },
  WRONG_CHAIN: {
    message:
      "This RPC endpoint is not X Layer (chain 196), so its results are refused.",
    retryable: false,
  },
  CIRCUIT_NOT_FOUND: {
    message:
      "That circuit is not available on X Layer. Check the processor address and circuit id.",
    retryable: false,
  },
  STATEFUL_EVAL: {
    message:
      "Stateful module needs step; reference not comparable in this mode.",
    retryable: false,
  },
  REF_PIN_MISMATCH: {
    message:
      "A referenced circuit has a different number of inputs or outputs than the REF expects.",
    retryable: false,
  },
  REF_NOT_CPU: {
    message:
      "That processor is not registered with TapeOut on X Layer, so its circuits can't be loaded or used in a REF.",
    retryable: false,
  },
  TAPEOUT_FEE: {
    message:
      "The tape-out fee must equal the processor's TAPEOUT_FEE exactly. Read the fee again and retry.",
    retryable: true,
  },
  INSUFFICIENT_TRANSISTORS: {
    message:
      "Your wallet holds too few NAND or LATCH transistors on this processor. Mint more, then tape out again.",
    retryable: false,
  },
  USER_REJECTED: {
    message: "You rejected the request in your wallet. Nothing was sent.",
    retryable: true,
  },
  INSUFFICIENT_FUNDS: {
    message: "Your wallet does not have enough OKB for the fee plus gas.",
    retryable: false,
  },
  ABORTED: {
    message: "The request was cancelled before X Layer answered.",
    retryable: true,
  },
  NETLIST_REJECTED: {
    message: "The processor rejected this netlist.",
    retryable: false,
  },
  CLOSURE_TOO_LARGE: {
    message:
      "This circuit pulls in too many other circuits through REF to load here.",
    retryable: false,
  },
  EVAL_TOO_LARGE: {
    message:
      "This circuit is too large to compare on X Layer: evaluating it needs more gas than the RPC allows for one read. Retrying won't help; the local simulator still works.",
    retryable: false,
  },
  UNKNOWN: {
    message:
      "Something went wrong talking to X Layer. The local simulator still works; retry.",
    retryable: true,
  },
};

/** Revert reasons of the processor contract that have their own code (cerebr-TAPEOUT.md §7, TAP-02 §3). */
const REASON_CODES: ReadonlyMap<string, ChainErrorCode> = new Map([
  ["no circuit", "CIRCUIT_NOT_FOUND"],
  ["has latch: use step", "STATEFUL_EVAL"],
  ["REF: pin mismatch", "REF_PIN_MISMATCH"],
  ["REF: target not a registered CPU", "REF_NOT_CPU"],
  ["tapeout fee", "TAPEOUT_FEE"],
]);

/** `tapeout` reverts for an ill-formed netlist (TAP-02 §3 conditions 1 to 7). */
const NETLIST_REASONS: ReadonlySet<string> = new Set([
  "bad opcode",
  "no outputs",
  "too many pins",
  "too few signals for outputs",
  "NAND: future signal",
  "REF: future signal",
  "LATCH d out of range",
  "REF size",
  "size overflow",
]);

const ERROR_STRING_SELECTOR = "0x08c379a0";
const PANIC_SELECTOR = "0x4e487b71";
/** A truncated netlist record reverts with Panic(0x32), array index out of bounds (TAP-02 §3). */
const TRUNCATED_RECORD_PANIC = 0x32n;

/** Custom errors seen from TapeOut contracts on X Layer, by selector. */
const CUSTOM_ERRORS: ReadonlyMap<
  string,
  { name: string; code: ChainErrorCode }
> = new Map([
  [
    "0x03dee4c5",
    { name: "ERC1155InsufficientBalance", code: "INSUFFICIENT_TRANSISTORS" },
  ],
  ["0x7e273289", { name: "ERC721NonexistentToken", code: "CIRCUIT_NOT_FOUND" }],
]);

const ERROR_NAME_CODES: ReadonlyMap<string, ChainErrorCode> = new Map([
  ["UserRejectedRequestError", "USER_REJECTED"],
  ["AbortError", "ABORTED"],
  ["TimeoutError", "RPC_TIMEOUT"],
  ["InsufficientFundsError", "INSUFFICIENT_FUNDS"],
  ["ChainMismatchError", "WRONG_CHAIN"],
  ["HttpRequestError", "RPC_UNAVAILABLE"],
]);

/** EIP-1193 "user rejected request". */
const USER_REJECTED_RPC_CODE = 4001;
const MAX_CAUSE_DEPTH = 8;

/** A failed chain read or write, classified at the point of failure. */
export class TapeoutChainError extends Error {
  readonly code: ChainErrorCode;
  readonly retryable: boolean;
  /** Raw revert data from the node, when the call reverted. */
  readonly revertData?: Hex;
  /** Decoded revert: the Error(string) reason, "panic 0x32", or a custom error name. */
  readonly revertReason?: string;

  constructor(
    code: ChainErrorCode,
    message: string,
    options: { cause?: unknown; revertData?: Hex; revertReason?: string } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "TapeoutChainError";
    this.code = code;
    this.retryable = COPY[code].retryable;
    this.revertData = options.revertData;
    this.revertReason = options.revertReason;
  }
}

/**
 * Turns any failure from a chain read, a wallet or viem into a code, user-facing copy and a
 * retry hint. Structured signals (error classes, EIP-1193 codes, revert data) win over text.
 */
export function explainChainError(error: unknown): ChainErrorExplanation {
  const { code, reason } = classifyError(error);
  const copy = COPY[code];
  const message =
    code === "NETLIST_REJECTED" && reason
      ? `${copy.message} Reason: "${reason}".`
      : copy.message;
  return { code, message, retryable: copy.retryable };
}

/**
 * Builds the error for a reverted call. The reason comes from the revert data when there is any,
 * otherwise from a node message of the form "execution reverted: <reason>".
 */
export function revertError(
  context: string,
  revert: { data?: Hex; message?: string },
  cause?: unknown,
): TapeoutChainError {
  const reason =
    (revert.data ? decodeRevertReason(revert.data) : undefined) ??
    revert.message?.match(/execution reverted:\s*(.+)$/i)?.[1]?.trim();
  const code = classifyRevert(revert.data, reason);
  return new TapeoutChainError(
    code,
    `${context} reverted${reason ? `: ${reason}` : " without a reason"}`,
    {
      cause,
      revertData: revert.data,
      revertReason: reason,
    },
  );
}

/** Error(string) reason, "panic 0x…", or a known custom error name; undefined when unrecognised. */
export function decodeRevertReason(data: Hex): string | undefined {
  const selector = data.slice(0, 10).toLowerCase();
  const body: Hex = `0x${data.slice(10)}`;
  if (selector === ERROR_STRING_SELECTOR) {
    return tryDecode(() => decodeAbiParameters([{ type: "string" }], body)[0]);
  }
  if (selector === PANIC_SELECTOR) {
    const panic = tryDecode(
      () => decodeAbiParameters([{ type: "uint256" }], body)[0],
    );
    return panic === undefined ? undefined : `panic 0x${panic.toString(16)}`;
  }
  return CUSTOM_ERRORS.get(selector)?.name;
}

function tryDecode<T>(decode: () => T): T | undefined {
  try {
    return decode();
  } catch {
    // A malformed revert payload carries no reason we can trust; callers keep the raw data instead.
    return undefined;
  }
}

function classifyRevert(
  data: Hex | undefined,
  reason: string | undefined,
): ChainErrorCode {
  if (reason !== undefined) {
    const byReason = classifyReason(reason);
    if (byReason !== undefined) return byReason;
  }
  return (
    (data && CUSTOM_ERRORS.get(data.slice(0, 10).toLowerCase())?.code) ??
    "UNKNOWN"
  );
}

function classifyReason(reason: string): ChainErrorCode | undefined {
  const code = REASON_CODES.get(reason);
  if (code !== undefined) return code;
  if (
    NETLIST_REASONS.has(reason) ||
    reason === `panic 0x${TRUNCATED_RECORD_PANIC.toString(16)}`
  ) {
    return "NETLIST_REJECTED";
  }
  for (const custom of CUSTOM_ERRORS.values()) {
    if (custom.name === reason) return custom.code;
  }
  return undefined;
}

interface Classification {
  code: ChainErrorCode;
  reason?: string;
}

function classifyError(error: unknown): Classification {
  const chain = causeChain(error);
  for (const node of chain) {
    const found = classifyStructured(node);
    if (found) return found;
  }
  for (const node of chain) {
    const found = classifyText(node);
    if (found) return found;
  }
  return { code: "UNKNOWN" };
}

function classifyStructured(node: unknown): Classification | undefined {
  if (node instanceof TapeoutChainError)
    return { code: node.code, reason: node.revertReason };
  if (!isRecord(node)) return undefined;
  if (node.code === USER_REJECTED_RPC_CODE) return { code: "USER_REJECTED" };
  const byName =
    typeof node.name === "string" ? ERROR_NAME_CODES.get(node.name) : undefined;
  if (byName) return { code: byName };

  if (typeof node.reason === "string") {
    const code = classifyReason(node.reason);
    if (code) return { code, reason: node.reason };
  }
  const nested = isRecord(node.data) ? node.data : undefined;
  if (nested && typeof nested.errorName === "string") {
    const reason =
      nested.errorName === "Error" && Array.isArray(nested.args)
        ? nested.args[0]
        : nested.errorName;
    const code =
      typeof reason === "string" ? classifyReason(reason) : undefined;
    if (code && typeof reason === "string") return { code, reason };
  }
  for (const candidate of [node.data, node.raw, nested?.data, node.signature]) {
    if (!isRevertData(candidate)) continue;
    const reason = decodeRevertReason(candidate);
    const code = classifyRevert(candidate, reason);
    if (code !== "UNKNOWN") return { code, reason };
  }
  return undefined;
}

const TEXT_PATTERNS: ReadonlyArray<[RegExp, ChainErrorCode]> = [
  [/user rejected|user denied|rejected the request/i, "USER_REJECTED"],
  [/insufficient funds/i, "INSUFFICIENT_FUNDS"],
  [/timed? ?out|timeout/i, "RPC_TIMEOUT"],
  [/abort/i, "ABORTED"],
  [
    /chain ?mismatch|wrong chain|does not match the target chain/i,
    "WRONG_CHAIN",
  ],
  [
    /fetch failed|failed to fetch|network ?error|ECONNREFUSED|ENOTFOUND|ECONNRESET|HTTP request failed/i,
    "RPC_UNAVAILABLE",
  ],
];

function classifyText(node: unknown): Classification | undefined {
  if (!isRecord(node)) return undefined;
  const text = [node.shortMessage, node.message, node.details]
    .filter((part) => typeof part === "string")
    .join("\n");
  if (text === "") return undefined;
  if (/revert/i.test(text)) {
    const reasons = [...REASON_CODES.keys(), ...NETLIST_REASONS];
    const reason = reasons.find((candidate) => text.includes(candidate));
    if (reason !== undefined)
      return { code: classifyReason(reason) ?? "UNKNOWN", reason };
  }
  const match = TEXT_PATTERNS.find(([pattern]) => pattern.test(text));
  return match ? { code: match[1] } : undefined;
}

function causeChain(error: unknown): unknown[] {
  const chain: unknown[] = [];
  let current: unknown = error;
  while (
    current !== undefined &&
    current !== null &&
    chain.length < MAX_CAUSE_DEPTH &&
    !chain.includes(current)
  ) {
    chain.push(current);
    current = isRecord(current) ? current.cause : undefined;
  }
  return chain;
}

function isRevertData(value: unknown): value is Hex {
  return (
    typeof value === "string" &&
    /^0x[0-9a-fA-F]{8}(?:[0-9a-fA-F]{2})*$/.test(value)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
