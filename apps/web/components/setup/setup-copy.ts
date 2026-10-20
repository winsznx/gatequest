import type {
  MintCheckId,
  MintConfirmation,
  ProcessorCheckId,
  ProcessorConfirmation,
} from "@gatequest/tapeout";
import {
  feeOutcome,
  feeSentence,
  pendingCopy,
  placeOf,
  type StatusCopy,
} from "../publish/publish-copy";
import { truncateMiddle } from "../ui/format-hex";

/** What each processor check compared, as a statement of what passing means. */
export function processorCheckTitle(id: ProcessorCheckId): string {
  switch (id) {
    case "transaction":
      return "The mined transaction is the one quoted";
    case "implementation":
      return "TapeOut's contracts ran the reviewed code";
    case "event":
      return "The factory recorded the new processor";
    case "registration":
      return "The factory registered it, and its two contracts name each other";
    case "code":
      return "Both of its contracts run the reviewed proxy code";
    case "terms":
      return "Its name, symbol, story, supply and price read back as quoted";
  }
}

/** What each mint check compared. */
export function mintCheckTitle(id: MintCheckId): string {
  switch (id) {
    case "transaction":
      return "The mined transaction is the one quoted";
    case "implementation":
      return "TapeOut's contracts ran the reviewed code";
    case "events":
      return "The transistors contract recorded the mint";
    case "balance":
      return "Your wallet holds the transistors minted";
  }
}

/** The result of creating the processor. Only PROCESSOR_VERIFIED is called verified. */
export function createStatusCopy(
  confirmation: ProcessorConfirmation,
  deployFee: bigint,
): StatusCopy {
  const place = placeOf(confirmation.network);
  switch (confirmation.status) {
    case "PROCESSOR_VERIFIED":
      return {
        tone: "pass",
        title: "Created and verified",
        body: `GateQuest's processor ${truncateMiddle(confirmation.circuits)} exists on ${place}. The factory registered it, and its code and terms read back as quoted.`,
      };
    case "PROCESSOR_UNVERIFIED":
      return {
        tone: "caution",
        title: "Created, but a check failed",
        body: `The factory created processor ${truncateMiddle(confirmation.circuits)} on ${place} in this transaction, but GateQuest couldn't confirm all of it. The failed check says what differed. If a read failed, checking again can clear it.`,
      };
    case "PENDING":
      return pendingCopy(confirmation, "processor creation", "create");
    case "PROCESSOR_FAILED":
      return {
        tone: "fault",
        title: "No processor was created",
        body: `${feeSentence(feeOutcome(confirmation), deployFee, "deploy fee")} ${confirmation.reason}`,
      };
  }
}

/** The result of minting one NAND. Only MINT_VERIFIED is called verified. */
export function mintStatusCopy(
  confirmation: MintConfirmation,
  value: bigint,
): StatusCopy {
  const place = placeOf(confirmation.network);
  switch (confirmation.status) {
    case "MINT_VERIFIED":
      return {
        tone: "pass",
        title: "Minted and verified",
        body: `${confirmation.amount === 1n ? "1 NAND transistor is" : `${confirmation.amount} NAND transistors are`} now in your wallet on GateQuest's processor on ${place}.`,
      };
    case "MINT_UNVERIFIED":
      return {
        tone: "caution",
        title: "Minted, but a check failed",
        body: `The transistors contract minted in this transaction, but GateQuest couldn't confirm all of it. The failed check says what differed. If a read failed, checking again can clear it.`,
      };
    case "PENDING":
      return pendingCopy(confirmation, "mint", "send");
    case "MINT_FAILED":
      return {
        tone: "fault",
        title: "Nothing was minted",
        body: `${feeSentence(feeOutcome(confirmation), value, "mint payment")} ${confirmation.reason}`,
      };
  }
}
