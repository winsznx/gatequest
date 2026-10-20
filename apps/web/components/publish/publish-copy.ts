import {
  type ChainNetwork,
  type ConfirmCheckId,
  placeOf as chainPlaceOf,
  type PendingCause,
  type TapeoutConfirmation,
} from "@gatequest/tapeout";
import { formatOkb } from "../../lib/okb";
import type { Resume } from "../../lib/use-publish";
import type { NoticeTone } from "../ui/notice";

/**
 * Where a result came from, in the app's copy: X Layer, or a local fork of it. The space in the
 * name doesn't break, so a heading never leaves "X" at the end of one line and "Layer" on the next.
 */
export function placeOf(network: ChainNetwork): string {
  return chainPlaceOf(network).replace("X Layer", "X\u00a0Layer");
}

/** What each confirmation check compared, as a short statement of what passing means. */
export function checkTitle(id: ConfirmCheckId, network: ChainNetwork): string {
  const place = placeOf(network);
  switch (id) {
    case "transaction":
      return "The mined transaction is the one quoted";
    case "implementation":
      return "TapeOut's contracts ran the reviewed code";
    case "events":
      return "The processor recorded the tape-out";
    case "netlist":
      return "The netlist reads back byte for byte";
    case "circuitInfo":
      return "Pin and gate counts read back as quoted";
    case "evaluation":
      return `Every row ${place} evaluated matches your preview`;
  }
}

export const OUTCOME_WORDS: Readonly<
  Record<"pass" | "fail" | "skipped", string>
> = {
  pass: "Passed",
  fail: "Failed",
  skipped: "Skipped",
};

export type FeeOutcome =
  /** The transaction reverted, so the value it carried stayed in the wallet. */
  | { kind: "not-spent"; paid: bigint | null }
  /** It went through without doing what was quoted, so its value was spent. */
  | { kind: "spent"; paid: bigint | null };

/** What a failed confirmation says about the transaction's cost. */
export interface FailedCost {
  /** The receipt says the transaction reverted. */
  reverted: boolean;
  /** Everything the sender was charged; null when it could not be read. */
  feePaidWei: bigint | null;
}

/**
 * Whether a failed transaction spent the value it carried, such as the publishing fee, as its
 * receipt says: a transaction that reverts keeps its value, and one that went through without
 * doing what was quoted spent it.
 */
export function feeOutcome(failed: FailedCost): FeeOutcome {
  return {
    kind: failed.reverted ? "not-spent" : "spent",
    paid: failed.feePaidWei,
  };
}

/** The outcome in words; `fee` names the value: "publishing fee". */
export function feeSentence(
  outcome: FeeOutcome,
  value: bigint,
  fee: string,
): string {
  switch (outcome.kind) {
    case "not-spent":
      return outcome.paid === null
        ? `The ${formatOkb(value)} ${fee} stayed in your wallet. Network fees couldn't be read yet. Check again to read them.`
        : `The ${formatOkb(value)} ${fee} stayed in your wallet. Network fees came to ${formatOkb(outcome.paid)}.`;
    case "spent":
      return outcome.paid === null
        ? `The ${formatOkb(value)} ${fee} was spent. What it cost in all couldn't be read yet. Check again to read it.`
        : `It cost ${formatOkb(outcome.paid)} in all, the ${formatOkb(value)} ${fee} included.`;
  }
}

export interface StatusCopy {
  tone: NoticeTone;
  title: string;
  body: string;
}

interface StatusContext {
  /** Where the circuit lives, as a sentence names it: "GateQuest's processor", "processor 0x839b…574e". */
  processor: string;
  /** The fee the quote carried. */
  fee: bigint;
}

/** A transaction still without a receipt, in words a confirmation's result shares. */
interface Unresolved {
  network: ChainNetwork;
  reason: string;
  cause: PendingCause;
}

/**
 * A confirmation that has no receipt yet. When the user stopped the wait, it says so, in the
 * words of the button they pressed, instead of claiming GateQuest is still waiting.
 */
export function pendingCopy(
  pending: Unresolved,
  /** What was sent: "tape-out", "processor creation", "mint". */
  subject: string,
  /** What not to do again: "publish", "create", "mint". */
  verb: string,
): StatusCopy {
  const place = placeOf(pending.network);
  return pending.cause === "stopped"
    ? {
        tone: "info",
        title: "Stopped checking",
        body: `Your ${subject} was sent and may already be on ${place}. Check again to read the result. Don't ${verb} it a second time.`,
      }
    : {
        tone: "caution",
        title: `Still waiting for ${place}`,
        body: pending.reason,
      };
}

function rows(count: number): string {
  return count === 1 ? "1 row" : `all ${count} rows`;
}

/**
 * The result of a publish in words. Only PUBLISHED_VERIFIED is called verified; a stored or
 * unconfirmed circuit is described by what was and was not compared.
 */
export function statusCopy(
  confirmation: TapeoutConfirmation,
  { processor, fee }: StatusContext,
): StatusCopy {
  const place = placeOf(confirmation.network);
  switch (confirmation.status) {
    case "PUBLISHED_VERIFIED":
      return {
        tone: "pass",
        title: "Published and verified",
        body: `Circuit #${confirmation.circuitId} is on ${processor} on ${place}. It read back byte for byte, and ${rows(confirmation.evaluations.length)} ${place} evaluated match your local preview.`,
      };
    case "PUBLISHED_STORED":
      return {
        tone: "info",
        title: "Published",
        body: `Circuit #${confirmation.circuitId} is stored on ${processor} on ${place} as quoted. Its outputs were not compared with your preview row by row; the checks below say why.`,
      };
    case "PUBLISHED_UNVERIFIED":
      return {
        tone: "caution",
        title: "Published, but a check failed",
        body: `Circuit #${confirmation.circuitId} is on ${processor} on ${place}, but GateQuest couldn't confirm it is what you quoted. The failed check says what differed. If a read failed, checking again can clear it.`,
      };
    case "PENDING":
      return pendingCopy(confirmation, "tape-out", "publish");
    case "PUBLISH_FAILED":
      return {
        tone: "fault",
        title: "Nothing was published",
        body: `${feeSentence(feeOutcome(confirmation), fee, "publishing fee")} ${confirmation.reason}`,
      };
  }
}

/**
 * One line for the panel that opened the wizard; the wizard keeps the full account. Verified words
 * appear only for PUBLISHED_VERIFIED, as in statusCopy.
 */
export function entrySummary(
  confirmation: TapeoutConfirmation,
  { processor, fee }: StatusContext,
): string {
  const place = placeOf(confirmation.network);
  switch (confirmation.status) {
    case "PUBLISHED_VERIFIED":
      return `Circuit #${confirmation.circuitId} on ${processor}. ${capitalized(place)} evaluated ${rows(confirmation.evaluations.length)} the same as your preview.`;
    case "PUBLISHED_STORED":
      return `Circuit #${confirmation.circuitId} on ${processor}, stored as quoted.`;
    case "PUBLISHED_UNVERIFIED":
      return `Circuit #${confirmation.circuitId} on ${processor}. A check failed, and the details say which.`;
    case "PENDING":
      return confirmation.cause === "stopped"
        ? "Your tape-out was sent, and GateQuest stopped checking on it. Don't publish it again."
        : "Your tape-out was sent but isn't confirmed yet. Don't send it again.";
    case "PUBLISH_FAILED":
      return feeSentence(feeOutcome(confirmation), fee, "publishing fee");
  }
}

/**
 * The title of a failed step, the same in the dialog and in the panel that opened it. `notDone`
 * names a failure at the wallet's prompt: "Not published".
 */
export function failureTitle<Q>(resume: Resume<Q>, notDone: string): string {
  switch (resume.step) {
    case "wallet":
      return "Your wallet didn't connect";
    case "quote":
      return "GateQuest couldn't finish the quote";
    case "sign":
      return notDone;
    case "confirm":
      return "GateQuest couldn't check the transaction";
    case "elsewhere":
      return "Your wallet sent a different transaction";
  }
}

function capitalized(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/** The heading over a sent transaction while GateQuest waits for it. */
export function sentTitle(network: ChainNetwork): string {
  return `Sent to ${placeOf(network)}`;
}

/** The lead under that heading; `what` names the transaction: "the tape-out". */
export function sentLead(what: string): string {
  return `Your wallet sent ${what}. Don't send it again.`;
}

/** The banner every step shows when the answers come from a local fork. */
export const FORK_BANNER = {
  title: "Local fork of X Layer",
  body: "These answers come from a local test node, not from X Layer. Nothing published here reaches X Layer, and its results are never shown as X Layer's.",
} as const;
