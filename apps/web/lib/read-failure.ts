import { explainChainError, X_LAYER } from "@gatequest/tapeout";

export interface ReadFailure {
  code: string;
  /** What failed, in this app's words. The retry control sits next to it. */
  message: string;
  retryable: boolean;
}

const ENDPOINTS = X_LAYER.rpcUrls.length;

/**
 * The reader tries X_LAYER.rpcUrls in order and moves on only while an endpoint gives no
 * answer, so a timeout or an unreachable endpoint that ends a read means every endpoint
 * was tried. Failures about the circuit itself keep the reader's own explanation.
 */
const APP_COPY: Readonly<Record<string, string>> = {
  RPC_TIMEOUT: `X Layer didn't answer in time. GateQuest tried all ${ENDPOINTS} public endpoints it reads from.`,
  RPC_UNAVAILABLE: `X Layer didn't answer. GateQuest tried all ${ENDPOINTS} public endpoints it reads from.`,
  RPC_ERROR: "X Layer answered with an error.",
  ABORTED: "The read was cancelled before X Layer answered.",
  EVAL_TOO_LARGE:
    "Evaluating this circuit needs more gas than an X Layer RPC endpoint allows for one read, so retrying won't help.",
  UNKNOWN: "Reading X Layer failed for a reason GateQuest doesn't recognize.",
};

/** A failure's code and the reader's message, worded for this app. */
export function readFailureCopy(code: string, message: string): string {
  return APP_COPY[code] ?? message;
}

/** explainChainError for chain reads, with the network failures in this app's words. */
export function explainReadFailure(error: unknown): ReadFailure {
  const { code, message, retryable } = explainChainError(error);
  return { code, message: readFailureCopy(code, message), retryable };
}
