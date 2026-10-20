import type {
  Address,
  ChainEvaluation,
  FailedTapeout,
  Hex,
  PublishedTapeout,
} from "@gatequest/tapeout";
import { describe, expect, it } from "vitest";
import {
  entrySummary,
  failureTitle,
  feeOutcome,
  feeSentence,
  sentLead,
  statusCopy,
} from "./publish-copy";

/** TAPEOUT_FEE on every X Layer processor read so far (write-path-verification.md, env-4). */
const FEE = 1_300_000_000_000_000n;
const GAS_USED = 237_699n;
const GAS_PRICE = 20_000_000n;
const GAS_COST = GAS_USED * GAS_PRICE;
const TX_HASH: Hex =
  "0x2a740096f59f27a6df70e3f27d52714dad1aaa6da83db791bb0f6a0300811a0e";
const AUTHOR: Address = "0xDE0Dd3A349628b6337d6C42C653498ef24622455";
/** A wallet as EIP-6963 announces one; only its name and identity matter to the copy. */
const WALLET = {
  uuid: "6c1f6d38-5e4b-4b8e-9d55-0d2a3c1e7f01",
  name: "Wallet One",
  icon: null,
  rdns: null,
  provider: { request: () => Promise.resolve(null) },
};
const CONTEXT = { processor: "GateQuest's processor", fee: FEE };

function row(index: number): ChainEvaluation {
  return {
    chainId: 196,
    network: "x-layer",
    cpu: "0x801D91fd7859344672eEfEeEb8730F22Aa817B08",
    id: 2n,
    inputs: [],
    packedInput: `0x0${index}`,
    packedOutput: "0x00",
    outputs: [0],
    blockNumber: 73_679_320n,
    rpcUrl: "https://rpc.xlayer.tech",
    calldata: "0x",
    via: "multicall3",
    startedAt: 0,
    completedAt: 1,
    latencyMs: 1,
  };
}

function published(
  status: PublishedTapeout["status"],
  network: PublishedTapeout["network"] = "x-layer",
): PublishedTapeout {
  return {
    status,
    network,
    txHash: TX_HASH,
    blockNumber: 73_679_320n,
    gasUsed: GAS_USED,
    effectiveGasPrice: GAS_PRICE,
    feePaidWei: FEE + GAS_COST,
    circuitId: 2n,
    author: AUTHOR,
    checks: [],
    evaluations: Array.from({ length: 8 }, (_, index) => row(index)),
  };
}

function failed(feePaidWei: bigint | null, reverted = true): FailedTapeout {
  return {
    status: "PUBLISH_FAILED",
    network: "x-layer",
    txHash: TX_HASH,
    blockNumber: 73_679_320n,
    gasUsed: GAS_USED,
    effectiveGasPrice: GAS_PRICE,
    feePaidWei,
    circuitId: null,
    author: null,
    reverted,
    reason:
      "The tape-out reverted, so nothing was published and its value stayed in the wallet; only gas was spent.",
    error: null,
  };
}

describe("statusCopy", () => {
  it("calls only a verified publish verified", () => {
    // #given
    const confirmation = published("PUBLISHED_VERIFIED");
    // #when
    const copy = statusCopy(confirmation, CONTEXT);
    // #then
    expect(copy).toEqual({
      tone: "pass",
      title: "Published and verified",
      body: "Circuit #2 is on GateQuest's processor on X\u00a0Layer. It read back byte for byte, and all 8 rows X\u00a0Layer evaluated match your local preview.",
    });
  });

  it("never uses a verified word for a stored or unconfirmed publish", () => {
    // #given
    const confirmations = [
      published("PUBLISHED_STORED"),
      published("PUBLISHED_UNVERIFIED"),
    ];
    // #when
    const copies = confirmations.map((confirmation) =>
      statusCopy(confirmation, CONTEXT),
    );
    // #then
    for (const copy of copies) {
      expect(`${copy.title} ${copy.body}`).not.toMatch(/verif/i);
    }
  });

  it("says a pending tape-out is still waiting and keeps the reason it gives", () => {
    // #given
    const reason =
      "Your tape-out was sent (tx 0x2a740096…811a0e), but no X Layer RPC answered, so it can't be confirmed yet. Check again in a moment, and don't send it a second time.";
    // #when
    const copy = statusCopy(
      {
        status: "PENDING",
        network: "x-layer",
        txHash: TX_HASH,
        reason,
        cause: "no-answer",
      },
      CONTEXT,
    );
    // #then
    expect(copy).toEqual({
      tone: "caution",
      title: "Still waiting for X\u00a0Layer",
      body: reason,
    });
  });

  it("says a reverted tape-out published nothing and kept the fee", () => {
    // #given
    const confirmation = failed(GAS_COST);
    // #when
    const copy = statusCopy(confirmation, CONTEXT);
    // #then
    expect(copy.title).toBe("Nothing was published");
    expect(copy.body).toBe(
      "The 0.0013 OKB publishing fee stayed in your wallet. Network fees came to 0.00000475398 OKB. The tape-out reverted, so nothing was published and its value stayed in the wallet; only gas was spent.",
    );
  });

  it("names the local fork instead of X Layer", () => {
    // #given
    const confirmation = published("PUBLISHED_VERIFIED", "local-fork");
    // #when
    const copy = statusCopy(confirmation, CONTEXT);
    // #then
    expect(copy.body).toBe(
      "Circuit #2 is on GateQuest's processor on the local fork of X\u00a0Layer. It read back byte for byte, and all 8 rows the local fork of X\u00a0Layer evaluated match your local preview.",
    );
  });

  it("says the user stopped checking, in the button's words, instead of still waiting", () => {
    // #given the user pressed Stop checking while X Layer was polled
    const stopped = {
      status: "PENDING",
      network: "x-layer",
      txHash: TX_HASH,
      reason: "Your tape-out was sent, but checking on it was cancelled.",
      cause: "stopped",
    } as const;
    // #when
    const copy = statusCopy(stopped, CONTEXT);
    // #then
    expect(copy).toEqual({
      tone: "info",
      title: "Stopped checking",
      body: "Your tape-out was sent and may already be on X\u00a0Layer. Check again to read the result. Don't publish it a second time.",
    });
  });
});

describe("entrySummary", () => {
  it("names the processor once, as the place the circuit is on", () => {
    // #given
    const confirmation = published("PUBLISHED_VERIFIED");
    // #when
    const summary = entrySummary(confirmation, CONTEXT);
    // #then
    expect(summary).toBe(
      "Circuit #2 on GateQuest's processor. X\u00a0Layer evaluated all 8 rows the same as your preview.",
    );
  });
});

describe("failureTitle", () => {
  it("names a failure by the step it happened in, the same in the dialog and the panel", () => {
    // #given
    const session = {
      wallet: null,
      account: AUTHOR,
    };
    // #when
    const titles = [
      failureTitle(
        { step: "quote", session: { ...session, wallet: WALLET } },
        "Not published",
      ),
      failureTitle(
        { step: "sign", session: { ...session, wallet: WALLET }, quote: null },
        "Not published",
      ),
      failureTitle(
        { step: "confirm", session, quote: null, txHash: TX_HASH },
        "Not published",
      ),
    ];
    // #then
    expect(titles).toEqual([
      "GateQuest couldn't finish the quote",
      "Not published",
      "GateQuest couldn't check the transaction",
    ]);
  });
});

describe("sentLead", () => {
  it("says once that the transaction was sent and must not be sent again", () => {
    // #when
    const lead = sentLead("the tape-out");
    // #then
    expect(lead).toBe("Your wallet sent the tape-out. Don't send it again.");
  });
});

describe("feeOutcome", () => {
  it("keeps the fee in the wallet when the receipt says the transaction reverted", () => {
    // #given
    const confirmation = failed(GAS_COST);
    // #when
    const outcome = feeOutcome(confirmation);
    // #then
    expect(outcome).toEqual({ kind: "not-spent", paid: GAS_COST });
  });

  it("counts the fee spent when the transaction went through without taping out", () => {
    // #given
    const confirmation = failed(GAS_COST + FEE, false);
    // #when
    const outcome = feeOutcome(confirmation);
    // #then
    expect(outcome).toEqual({ kind: "spent", paid: GAS_COST + FEE });
  });

  it("still says where the fee went when the charge could not be read", () => {
    // #given
    const confirmation = failed(null);
    // #when
    const sentence = feeSentence(
      feeOutcome(confirmation),
      FEE,
      "publishing fee",
    );
    // #then
    expect(sentence).toBe(
      "The 0.0013 OKB publishing fee stayed in your wallet. Network fees couldn't be read yet. Check again to read them.",
    );
  });
});
