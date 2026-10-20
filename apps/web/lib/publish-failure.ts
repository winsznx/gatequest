import { explainChainError, TapeoutChainError } from "@gatequest/tapeout";
import type { PublishFailure } from "./use-publish";

/**
 * Copy for a quote or a confirmation that failed, in the publish flow's words. The publish core's
 * own explanations are written for comparisons ("the local simulator still works"), so failures
 * that only mean "nobody answered" are worded here for a transaction instead, naming a local fork
 * when the failed request went to one.
 */

/** Where a failed request went, in the words each sentence needs. */
interface Place {
  /** At the start of a sentence: "X Layer", "The local fork". */
  subject: string;
  /** Inside one: "X Layer", "the local fork". */
  name: string;
}

const X_LAYER_PLACE: Place = { subject: "X Layer", name: "X Layer" };

const FORK_PLACE: Place = {
  subject: "The local fork",
  name: "the local fork",
};

// Every quote failure sits beside a "Check again" button, so the copy uses the button's words.
function quoteCopy(code: string, place: Place): string | undefined {
  switch (code) {
    case "RPC_TIMEOUT":
      return `${place.subject} didn't answer in time, so GateQuest couldn't check this transaction. Nothing was sent. Check again in a moment.`;
    case "RPC_UNAVAILABLE":
      return `${place.subject} didn't answer, so GateQuest couldn't check this transaction. Nothing was sent. Check again in a moment.`;
    case "RPC_ERROR":
      return `${place.subject} answered with an error, so GateQuest couldn't check this transaction. Nothing was sent. Check again in a moment.`;
    case "ABORTED":
      return `The check was cancelled before ${place.name} answered. Nothing was sent.`;
    default:
      return undefined;
  }
}

function detailOf(error: unknown): { code: string; detail: string } {
  if (error instanceof TapeoutChainError) {
    return { code: error.code, detail: explainChainError(error).message };
  }
  // quoteTapeout, tapeoutTransaction and confirmTapeout throw RangeError for arguments they refuse.
  if (error instanceof RangeError) {
    return { code: "INVALID_REQUEST", detail: error.message };
  }
  const { code, message } = explainChainError(error);
  return { code, detail: message };
}

export function publishFailure(
  error: unknown,
  step: "quote" | "confirm",
): PublishFailure {
  const { code, detail } = detailOf(error);
  if (step === "quote") {
    const place =
      error instanceof TapeoutChainError && error.network === "local-fork"
        ? FORK_PLACE
        : X_LAYER_PLACE;
    return {
      code,
      message:
        quoteCopy(code, place) ??
        `GateQuest couldn't check this transaction: ${detail} Nothing was sent.`,
    };
  }
  return {
    code,
    message: `Your wallet sent the transaction, but GateQuest couldn't check it: ${detail} Don't send it again. Check again in a moment.`,
  };
}
