import type { Locator, Page } from "@playwright/test";
import {
  decodeFunctionResult,
  encodeFunctionData,
  getAddress,
  isHex,
  numberToHex,
} from "viem";
import { transistorsAbi } from "../../../packages/tapeout/src/index";
import { E2E_PROCESSOR } from "../e2e-seeds";
import { PROTOCOL_FEE } from "../fake-tapeout";
import { expect, loadSolution, test } from "../fixtures";

/*
 * A transaction the wallet sent is never forgotten or offered again: not when the wallet switches
 * networks while its prompt is open, not when it is slow to say where it sent the transaction,
 * not when it really sent it elsewhere, and not across a reload while X Layer has not answered.
 */

const TRANSISTORS = getAddress(E2E_PROCESSOR.transistors);

async function openReview(page: Page, walletName: string): Promise<Locator> {
  await page.goto("/play/press");
  await loadSolution(page);
  const compiled = page.getByRole("region", { name: "Compiled for X Layer" });
  await compiled
    .getByRole("button", { name: "Publish this parent circuit" })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Publish this parent circuit",
  });
  await dialog.getByRole("button", { name: `Connect ${walletName}` }).click();
  await expect(
    dialog.getByRole("button", { name: "Publish parent circuit" }),
  ).toBeEnabled();
  return dialog;
}

test.describe("a sent tape-out", () => {
  test.use({ reducedMotion: "reduce" });

  test.describe("from a wallet with a network per site", () => {
    test.use({
      walletOptions: { bindsToArrivalChain: true, lookUp: "current-chain" },
    });

    test("is verified on X Layer when the user switches networks while the prompt is open", async ({
      page,
      chain,
      wallet,
    }) => {
      // #given a prompt the user leaves open while they switch the wallet to Ethereum
      const dialog = await openReview(page, "Test Wallet");
      const prompt = wallet.hold("eth_sendTransaction");
      await dialog
        .getByRole("button", { name: "Publish parent circuit" })
        .click();
      await prompt.arrived;
      wallet.switchTo(1);
      // #when they approve it
      prompt.release();
      // #then the transaction it sent on X Layer is confirmed there, and nothing offers it again
      await expect(
        dialog.getByRole("heading", { name: "Published and verified" }),
      ).toBeVisible();
      await expect(dialog.getByRole("alert")).toHaveCount(0);
      const [sent] = chain.tapeout.transactions();
      await expect(dialog.locator(`[data-hex="${sent?.hash}"]`)).toBeVisible();
      expect(chain.tapeout.transactions()).toHaveLength(1);
    });
  });

  test.describe("from a wallet that never says where it sent it", () => {
    test.use({ walletOptions: { lookUp: "never" } });

    test("shows the hash at once and is verified on X Layer", async ({
      page,
      chain,
      wallet,
    }) => {
      // #given
      void wallet;
      const dialog = await openReview(page, "Test Wallet");
      const receipt = chain.hold(({ call }) => call.kind === "receipt");
      // #when
      await dialog
        .getByRole("button", { name: "Publish parent circuit" })
        .click();
      await receipt.arrived;
      // #then the hash is on screen while X Layer is asked, though the wallet never answers
      await expect(
        dialog.getByRole("heading", { name: "Sent to X Layer" }),
      ).toBeVisible();
      const [sent] = chain.tapeout.transactions();
      await expect(dialog.locator(`[data-hex="${sent?.hash}"]`)).toBeVisible();
      receipt.release();
      await expect(
        dialog.getByRole("heading", { name: "Published and verified" }),
      ).toBeVisible();
    });
  });

  test("signed for another network keeps its hash, and is offered again only once X Layer has no record of it", async ({
    page,
    chain,
    wallet,
  }) => {
    test.slow();
    // #given a wallet that signs the next transaction for Ethereum, whatever it was asked
    const dialog = await openReview(page, "Test Wallet");
    wallet.sendNextOn(1);
    // #when
    await dialog
      .getByRole("button", { name: "Publish parent circuit" })
      .click();
    // #then it is reported with its hash, and nothing is offered while X Layer is asked about it
    await expect(dialog).toContainText(
      "Your wallet reports that it sent this transaction on another network, not X Layer.",
    );
    await expect(
      dialog.getByRole("button", { name: "Quote again" }),
    ).toHaveCount(0);
    await expect(dialog).toContainText(
      "X Layer has no record of this transaction, so it did nothing there.",
      { timeout: 30_000 },
    );
    const [request] = wallet.requestsFor("eth_sendTransaction");
    expect(request).toBeDefined();
    await expect(dialog.getByRole("alert")).toContainText("Transaction 0x");
    await expect(
      dialog.getByRole("button", { name: "Quote again" }),
    ).toBeVisible();
    expect(chain.tapeout.transactions()).toEqual([]);
  });

  test("is picked up after a reload and checked on X Layer before the board is offered again", async ({
    page,
    chain,
    wallet,
  }) => {
    // #given a tape-out the wallet sent, whose receipt X Layer has not served yet
    void wallet;
    const dialog = await openReview(page, "Test Wallet");
    const before = chain.hold(({ call }) => call.kind === "receipt");
    await dialog
      .getByRole("button", { name: "Publish parent circuit" })
      .click();
    await before.arrived;
    const [sent] = chain.tapeout.transactions();
    // #when the page reloads while X Layer still has not answered
    const after = chain.hold(({ call }) => call.kind === "receipt");
    await page.reload();
    await after.arrived;
    // #then the entry shows the sent tape-out instead of offering to publish the board again
    const entry = page.getByRole("region", { name: "Compiled for X Layer" });
    await expect(entry).toContainText(
      "Sent. Waiting for X Layer to include it. Don't send it again.",
    );
    await expect(
      entry.getByRole("button", { name: "Publish this parent circuit" }),
    ).toHaveCount(0);
    await entry.getByRole("button", { name: "Show progress" }).click();
    const reopened = page.getByRole("dialog", {
      name: "Publish this parent circuit",
    });
    await expect(reopened.locator(`[data-hex="${sent?.hash}"]`)).toBeVisible();
    before.release();
    after.release();
    await expect(
      reopened.getByRole("heading", { name: "Published and verified" }),
    ).toBeVisible();
    expect(chain.tapeout.transactions()).toHaveLength(1);
  });
});

test.describe("a NAND-native tape-out", () => {
  test.use({ reducedMotion: "reduce" });

  test("says what it burns from the wallet, before and after publishing", async ({
    page,
    chain,
    wallet,
  }) => {
    // #given a press board whose output is wired straight from an input, which compiles to a
    // NOT-NOT pair of NAND gates, and a wallet holding 2 NAND transistors on GateQuest
    await page.goto("/play/press");
    await loadSolution(page);
    await page.evaluate(() => {
      const key = "gatequest:draft:press";
      const stored = JSON.parse(localStorage.getItem(key) ?? "null") as {
        circuit: {
          nodes: { kind: string }[];
          wires: unknown[];
        };
      };
      stored.circuit.nodes = stored.circuit.nodes.filter(
        (node) => node.kind === "INPUT" || node.kind === "OUTPUT",
      );
      stored.circuit.wires = [
        {
          id: "wire-straight",
          from: { node: "in-0", pin: "out" },
          to: { node: "out-0", pin: "in" },
        },
      ];
      localStorage.setItem(key, JSON.stringify(stored));
    });
    await page.reload();
    await chain.request("eth_sendTransaction", [
      {
        from: wallet.account,
        to: TRANSISTORS,
        data: encodeFunctionData({
          abi: transistorsAbi,
          functionName: "mint",
          args: [0n, 2n],
        }),
        value: numberToHex(PROTOCOL_FEE),
        gas: numberToHex(300_000n),
      },
    ]);
    const held = async (): Promise<bigint> => {
      const data = await chain.request("eth_call", [
        {
          to: TRANSISTORS,
          data: encodeFunctionData({
            abi: transistorsAbi,
            functionName: "balanceOf",
            args: [wallet.account, 0n],
          }),
        },
        "latest",
      ]);
      if (typeof data !== "string" || !isHex(data)) {
        throw new Error("balanceOf returned no hex data");
      }
      return decodeFunctionResult({
        abi: transistorsAbi,
        functionName: "balanceOf",
        data,
      });
    };
    // #when
    const dialog = await openReviewFromEntry(page);
    // #then the review counts the transistors among the costs
    await expect(dialog).toContainText(
      "TransistorsBurns 2 NAND transistors from your wallet on GateQuest. You hold 2 NAND.",
    );
    await expect(dialog).toContainText(
      "and 2 NAND transistors from your wallet.",
    );
    await dialog
      .getByRole("button", { name: "Publish parent circuit" })
      .click();
    await expect(
      dialog.getByRole("heading", { name: "Published and verified" }),
    ).toBeVisible();
    await expect(dialog).toContainText(
      "Transistors2 NAND transistors burned from your wallet",
    );
    expect(await held()).toBe(0n);
  });
});

async function openReviewFromEntry(page: Page): Promise<Locator> {
  const compiled = page.getByRole("region", { name: "Compiled for X Layer" });
  await compiled
    .getByRole("button", { name: "Publish this parent circuit" })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Publish this parent circuit",
  });
  await dialog.getByRole("button", { name: "Connect Test Wallet" }).click();
  await expect(
    dialog.getByRole("button", { name: "Publish parent circuit" }),
  ).toBeEnabled();
  return dialog;
}

test.describe("the workshop at 1280 by 800", () => {
  test.use({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });

  for (const mission of ["press", "half-adder"]) {
    test(`fits ${mission} and its prepublished parent's panel in the window`, async ({
      page,
    }) => {
      // #when
      await page.goto(`/play/${mission}`);
      const panel = page.getByRole("region", {
        name: "Prepublished demo composition",
      });
      await expect(panel).toBeVisible();
      // #then
      const widths = await page.evaluate(() => ({
        page: document.documentElement.scrollWidth,
        window: window.innerWidth,
      }));
      expect(widths.page).toBeLessThanOrEqual(widths.window);
      const button = await panel
        .getByRole("button", { name: "Run on X Layer" })
        .boundingBox();
      const box = await panel.boundingBox();
      expect(button && box ? button.x + button.width : 0).toBeLessThanOrEqual(
        box ? box.x + box.width : 0,
      );
    });
  }
});
