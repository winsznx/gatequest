import type { Locator, Page } from "@playwright/test";
import { decodeFunctionData, getAddress } from "viem";
import { circuitsAbi } from "../../../packages/tapeout/src/index";
import { E2E_PRESS_PARENT, E2E_PROCESSOR } from "../e2e-seeds";
import { TAPEOUT_FEE } from "../fake-tapeout";
import { causeSentence, expect, loadSolution, test } from "../fixtures";

/*
 * Publishing the press mission's parent from the learner's own wallet, in the seeded build, whose
 * pinned GateQuest processor the fake chain serves. The seeded parent is circuit #1 and the half
 * adder's #2, so the learner's tape-out is predicted to become #3.
 */

const PREDICTED_ID = 3n;
const GATEQUEST_CPU = getAddress(E2E_PROCESSOR.cpu);

/** The press mission with its worked solution on the board, and the wizard opened from it. */
async function openPublishing(page: Page): Promise<Locator> {
  await page.goto("/play/press");
  await loadSolution(page);
  const compiled = page.getByRole("region", { name: "Compiled for X Layer" });
  await expect(compiled).toContainText(
    "Publish it on GateQuest's processor from your own wallet.",
  );
  await compiled
    .getByRole("button", { name: "Publish this parent circuit" })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Publish this parent circuit",
  });
  await expect(
    dialog.getByRole("heading", { name: "Choose a wallet" }),
  ).toBeVisible();
  return dialog;
}

async function reviewQuote(dialog: Locator): Promise<void> {
  await dialog.getByRole("button", { name: "Connect Test Wallet" }).click();
  await expect(
    dialog.getByRole("heading", { name: "Review before you publish" }),
  ).toBeVisible();
}

test.describe("publishing the press parent", () => {
  test.use({ reducedMotion: "reduce" });

  test("quotes it, has the wallet sign it, verifies it on X Layer and runs the press from it", async ({
    page,
    chain,
    wallet,
  }) => {
    const dialog = await openPublishing(page);

    await test.step("the review shows the exact fee, the gas estimate and the predicted circuit id", async () => {
      await reviewQuote(dialog);
      await expect(dialog).toContainText(
        new RegExp(
          `Publish your board as parent circuit #${PREDICTED_ID} on GateQuest for 0\\.0013 OKB plus about [\\d.]+ OKB gas\\.`,
        ),
      );
      await expect(dialog).toContainText("AND #1 on GateSmith, used twice.");
      await expect(dialog).toContainText(
        `Circuit id#${PREDICTED_ID}, or higher if someone else publishes first`,
      );
      await expect(
        dialog.locator(`[data-hex="${GATEQUEST_CPU}"]`).first(),
      ).toBeVisible();
      await expect(dialog).toContainText(
        "Publishing fee0.0013 OKB exactly, the processor's fixed publishing fee",
      );
      await expect(dialog).toContainText(
        /Gasabout [\d.]+ OKB an estimate: up to 321,600 gas \(the estimate plus 20%\) at 0\.02 gwei/,
      );
      await expect(
        dialog
          .getByRole("status")
          .filter({ hasText: "Quote ready: 0.0013 OKB publishing fee" }),
      ).toHaveCount(1);
      await expect(dialog).toContainText("In allabout 0.00131 OKB");
      await expect(
        dialog.locator(`[data-hex="${wallet.account}"]`),
      ).toBeVisible();
      expect(chain.tapeout.transactions()).toEqual([]);
    });

    const signature = wallet.hold("eth_sendTransaction");
    await test.step("the wallet holds the transaction until the user approves it", async () => {
      await dialog
        .getByRole("button", { name: "Publish parent circuit" })
        .click();
      await signature.arrived;
      await expect(
        dialog.getByRole("status").filter({
          hasText: "Confirm in Test Wallet. Nothing is sent until you approve.",
        }),
      ).toHaveCount(1);
      await expect(dialog).toContainText(
        "Your wallet has the transaction. Approve it there to publish",
      );
      expect(chain.tapeout.transactions()).toEqual([]);
    });

    const receipt = chain.hold(({ call }) => call.kind === "receipt");
    await test.step("once approved, the exact quoted tapeout is sent and the wizard waits for X Layer", async () => {
      signature.release();
      await receipt.arrived;
      await expect(
        dialog.getByRole("heading", { name: "Sent to X Layer" }),
      ).toBeVisible();
      await expect(dialog).toContainText("Don't send it again.");
      const [sent] = chain.tapeout.transactions();
      expect(sent?.from).toBe(wallet.account);
      expect(sent?.to).toBe(GATEQUEST_CPU);
      expect(sent?.value).toBe(TAPEOUT_FEE);
      expect(
        decodeFunctionData({ abi: circuitsAbi, data: sent?.data ?? "0x" }),
      ).toEqual({
        functionName: "tapeout",
        args: [E2E_PRESS_PARENT.netlist, 3, 1],
      });
    });

    await test.step("every confirmation check passes, so the circuit is called published and verified", async () => {
      receipt.release();
      await expect(
        dialog.getByRole("heading", { name: "Published and verified" }),
      ).toBeVisible();
      await expect(dialog).toContainText(
        `Circuit #${PREDICTED_ID} is on GateQuest's processor on X Layer. It read back byte for byte, and all 8 rows X Layer evaluated match your local preview.`,
      );
      await dialog.getByText("All 6 checks passed").click();
      const checks = dialog
        .getByRole("listitem")
        .filter({ hasText: /^(Passed|Failed|Skipped):/ });
      await expect(checks).toHaveCount(6);
      await expect(checks.filter({ hasText: "Passed:" })).toHaveCount(6);
      await expect(dialog).toContainText(
        "Every row X Layer evaluated matches your preview",
      );
    });

    await test.step("Run on X Layer drives the press from the new parent", async () => {
      await dialog.getByRole("button", { name: "Run on X Layer" }).click();
      await expect(dialog).toHaveCount(0);
      const machine = page.getByRole("region", { name: "Stamping press" });
      await expect(
        page.locator('[data-source="CHAIN_USER_PUBLISHED"]').first(),
      ).toBeVisible();
      await expect(
        page.getByText(
          `The machine runs on your circuit #${PREDICTED_ID} on GateQuest.`,
          { exact: false },
        ),
      ).toBeVisible();
      await expect(causeSentence(page)).toHaveText(
        new RegExp(
          `^Guard closed=0 · Left button=0 · Right button=0 → your circuit #${PREDICTED_ID} on GateQuest returned 0 at block [\\d,]+ → press holds$`,
        ),
      );
      for (const name of ["Guard closed", "Left button", "Right button"]) {
        await machine.getByRole("switch", { name }).click();
      }
      await expect(causeSentence(page)).toHaveText(
        new RegExp(
          `^Guard closed=1 · Left button=1 · Right button=1 → your circuit #${PREDICTED_ID} on GateQuest returned 1 at block [\\d,]+ → press stamps$`,
        ),
      );
      const asked = chain
        .evals()
        .filter(
          ({ cpu, id }) =>
            getAddress(cpu) === GATEQUEST_CPU && id === PREDICTED_ID,
        )
        .map(({ inputs }) => inputs);
      expect(asked).toContain("0x07");
    });
  });

  test("says nothing was sent when the user rejects the transaction in the wallet", async ({
    page,
    chain,
    wallet,
  }) => {
    // #given a reviewed quote, and a user who will decline the wallet's prompt
    const dialog = await openPublishing(page);
    await reviewQuote(dialog);
    wallet.declineNext("eth_sendTransaction");
    // #when
    await dialog
      .getByRole("button", { name: "Publish parent circuit" })
      .click();
    // #then
    const failure = dialog.getByRole("alert");
    await expect(failure).toContainText("Not published");
    await expect(failure).toContainText(
      "You declined the request in your wallet. Nothing was sent.",
    );
    expect(wallet.requestsFor("eth_sendTransaction")).toHaveLength(1);
    expect(chain.tapeout.transactions()).toEqual([]);
    await expect(
      dialog.getByRole("button", { name: "Publish parent circuit" }),
    ).toBeEnabled();

    await dialog.getByRole("button", { name: "Close" }).click();
    const entry = page.getByRole("region", { name: "Compiled for X Layer" });
    await expect(
      entry.getByText("Not published", { exact: true }),
    ).toBeVisible();
    await expect(
      entry.getByRole("status").filter({
        hasText:
          "Not published: You declined the request in your wallet. Nothing was sent.",
      }),
    ).toHaveCount(1);
  });

  test.describe("with a wallet on another network", () => {
    test.use({ walletOptions: { chainId: 1 } });

    test("asks it to switch to X Layer, adding X Layer first, before anything is quoted", async ({
      page,
      wallet,
    }) => {
      // #given a wallet on Ethereum that does not know X Layer yet
      const dialog = await openPublishing(page);
      const switching = wallet.hold("wallet_switchEthereumChain");
      // #when
      await dialog.getByRole("button", { name: "Connect Test Wallet" }).click();
      // #then
      await switching.arrived;
      await expect(
        dialog.getByRole("button", {
          name: "Switch to X Layer in Test Wallet",
        }),
      ).toBeVisible();
      switching.release();

      await expect(
        dialog.getByRole("heading", { name: "Review before you publish" }),
      ).toBeVisible();
      expect(wallet.chainId).toBe(196);
      expect(
        wallet
          .requestsFor("wallet_switchEthereumChain")
          .map(({ params }) => params),
      ).toEqual([[{ chainId: "0xc4" }]]);
      const [added] = wallet.requestsFor("wallet_addEthereumChain");
      expect(added?.params).toEqual([
        expect.objectContaining({
          chainId: "0xc4",
          chainName: "X Layer Mainnet",
          nativeCurrency: { name: "OKB", symbol: "OKB", decimals: 18 },
        }),
      ]);
    });

    test("stops with nothing sent when the user declines the switch", async ({
      page,
      chain,
      wallet,
    }) => {
      // #given a user who will decline the switch
      const dialog = await openPublishing(page);
      wallet.declineNext("wallet_switchEthereumChain");
      // #when
      await dialog.getByRole("button", { name: "Connect Test Wallet" }).click();
      // #then
      const failure = dialog.getByRole("alert");
      await expect(failure).toContainText("Your wallet didn't connect");
      await expect(failure).toContainText(
        "You declined the request in your wallet. Nothing was sent.",
      );
      expect(wallet.chainId).toBe(1);
      expect(
        chain.journal.filter(
          ({ request: { call } }) => call.kind === "estimateGas",
        ),
      ).toEqual([]);
    });
  });

  test("lists the quote's blockers instead of offering to publish, and publishes once they clear", async ({
    page,
    chain,
    wallet,
  }) => {
    // #given a factory upgraded to code GateQuest has not reviewed
    const upgraded = getAddress("0x00000000000000000000000000000000000c0ded");
    chain.tapeout.changeFactoryImplementation(upgraded);
    const dialog = await openPublishing(page);
    // #when
    await reviewQuote(dialog);
    // #then
    const blockers = dialog
      .locator("[data-tone]")
      .filter({ hasText: "This can't be published yet" });
    await expect(blockers).toContainText(
      "TapeOut's contracts on X Layer have changed since GateQuest reviewed them: the factory implementation is",
    );
    await expect(blockers).toContainText(
      "Publishing stays off until the new code has been reviewed.",
    );
    await expect(blockers.locator(`[data-hex="${upgraded}"]`)).toBeVisible();
    await expect(
      blockers.locator(
        '[data-hex="0x336e9F0F4c3fEe7C8c803377e4DEA00293f4ae2a"]',
      ),
    ).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "Publish parent circuit" }),
    ).toHaveCount(0);
    expect(wallet.requestsFor("eth_sendTransaction")).toEqual([]);
    // #when the factory is back on the reviewed code and the quote is taken again
    chain.tapeout.restorePins();
    await dialog.getByRole("button", { name: "Check again" }).click();
    // #then
    await expect(
      dialog.getByRole("button", { name: "Publish parent circuit" }),
    ).toBeVisible();
    await expect(blockers).toHaveCount(0);
  });
});
