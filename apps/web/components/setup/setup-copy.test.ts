import type {
  Address,
  CreatedProcessor,
  FailedMint,
  Hex,
  MintedTransistors,
} from "@gatequest/tapeout";
import { describe, expect, it } from "vitest";
import { createStatusCopy, mintStatusCopy } from "./setup-copy";

/** factory.deployFee() on X Layer on 2026-10-18 (write-path-verification.md). */
const DEPLOY_FEE = 6_600_000_000_000_000n;
/** protocolFee() of every X Layer processor read so far, the whole price of a mint at mintPrice 0. */
const MINT_VALUE = 660_000_000_000_000n;
const TX_HASH: Hex =
  "0x2a740096f59f27a6df70e3f27d52714dad1aaa6da83db791bb0f6a0300811a0e";
/** The processor createCPU made on the fork in evidence/chain/fork-rehearsal-2026-10-19T22-19-13Z.json. */
const CIRCUITS: Address = "0x801D91fd7859344672eEfEeEb8730F22Aa817B08";
const TRANSISTORS: Address = "0x544100305fe35cB8940AD8477402190231f23da0";
const CREATOR: Address = "0x02652D9B94AD7f4026c27D3EEaa87c1bBe6B95B1";

const MINED = {
  network: "x-layer" as const,
  txHash: TX_HASH,
  blockNumber: 73_679_314n,
  gasUsed: 762_934n,
  effectiveGasPrice: 20_000_000n,
};

function created(status: CreatedProcessor["status"]): CreatedProcessor {
  return {
    ...MINED,
    status,
    feePaidWei: DEPLOY_FEE + 762_934n * 20_000_000n,
    circuits: CIRCUITS,
    transistors: TRANSISTORS,
    creator: CREATOR,
    checks: [],
    creditedWei: 0n,
  };
}

function minted(status: MintedTransistors["status"]): MintedTransistors {
  return {
    ...MINED,
    status,
    feePaidWei: MINT_VALUE,
    transistors: TRANSISTORS,
    id: 0,
    amount: 1n,
    balance: 1n,
    checks: [],
  };
}

describe("createStatusCopy", () => {
  it("calls only a verified processor verified", () => {
    // #given
    const confirmation = created("PROCESSOR_VERIFIED");
    // #when
    const copy = createStatusCopy(confirmation, DEPLOY_FEE);
    // #then
    expect(copy).toEqual({
      tone: "pass",
      title: "Created and verified",
      body: "GateQuest's processor 0x801D…7B08 exists on X\u00a0Layer. The factory registered it, and its code and terms read back as quoted.",
    });
  });

  it("never uses a verified word for a processor a check failed on", () => {
    // #given
    const confirmation = created("PROCESSOR_UNVERIFIED");
    // #when
    const copy = createStatusCopy(confirmation, DEPLOY_FEE);
    // #then
    expect(`${copy.title} ${copy.body}`).not.toMatch(/verif/i);
  });
});

describe("mintStatusCopy", () => {
  it("says one NAND is in the wallet after a verified mint", () => {
    // #given
    const confirmation = minted("MINT_VERIFIED");
    // #when
    const copy = mintStatusCopy(confirmation, MINT_VALUE);
    // #then
    expect(copy.body).toBe(
      "1 NAND transistor is now in your wallet on GateQuest's processor on X\u00a0Layer.",
    );
  });

  it("says a reverted mint kept its payment", () => {
    // #given
    const failed: FailedMint = {
      ...MINED,
      status: "MINT_FAILED",
      reverted: true,
      feePaidWei: 137_699n * 20_000_000n,
      reason:
        "The mint reverted, so no transistors were minted and its value stayed in the wallet; only gas was spent.",
      error: null,
    };
    // #when
    const copy = mintStatusCopy(failed, MINT_VALUE);
    // #then
    expect(copy.title).toBe("Nothing was minted");
    expect(copy.body).toMatch(
      /^The 0\.00066 OKB mint payment stayed in your wallet\./,
    );
  });
});
