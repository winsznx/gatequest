import { decodeFunctionData, getAddress } from "viem";
import { GATEQUEST_PROCESSOR } from "../../packages/content/src/index";
import {
  factoryAbi,
  transistorsAbi,
  X_LAYER,
} from "../../packages/tapeout/src/index";
import { DEPLOY_FEE, PROTOCOL_FEE } from "./fake-tapeout";
import { expect, test } from "./fixtures";

test.describe("setting up GateQuest's processor", () => {
  test.use({ reducedMotion: "reduce" });
  // Once the real processor is pinned, the page offers no second one, by design.
  test.skip(
    GATEQUEST_PROCESSOR !== null,
    "GateQuest's processor is pinned, so /setup/processor offers no createCPU.",
  );

  test("creates it from the wallet, checks it on X Layer, mints its first NAND and gives the pin command", async ({
    page,
    chain,
    wallet,
  }) => {
    await page.goto("/setup/processor");
    await expect(
      page.getByRole("heading", {
        level: 1,
        name: "Set up GateQuest's processor",
      }),
    ).toBeVisible();
    // A build that reads from X Layer itself shows no fork banner.
    await expect(page.getByText("Local fork of X Layer")).toHaveCount(0);
    const create = page.getByRole("region", { name: "Create the processor" });
    const predicted = chain.tapeout.nextProcessor();

    await test.step("the review shows GateQuest's terms, the live deploy fee and the processor the dry run made", async () => {
      await create
        .getByRole("button", { name: "Create GateQuest's processor" })
        .click();
      await expect(
        create.getByRole("heading", { name: "Choose a wallet" }),
      ).toBeVisible();
      await create.getByRole("button", { name: "Connect Test Wallet" }).click();
      await expect(
        create.getByRole("heading", { name: "Review before you create it" }),
      ).toBeVisible();
      const facts = create.locator("dl").first();
      await expect(facts).toContainText("NameGateQuest");
      await expect(facts).toContainText("SymbolGQ");
      await expect(facts).toContainText("Supply10,000 transistors");
      await expect(
        facts.locator(`[data-hex="${predicted.circuits}"]`),
      ).toBeVisible();
      await expect(create).toContainText("Deploy fee0.0066 OKB exactly");
      await expect(create).toContainText(
        /Gasabout [\d.]+ OKB an estimate: up to 888,572 gas \(the estimate plus 20%\) at 0\.02 gwei/,
      );
      expect(chain.tapeout.transactions()).toEqual([]);
    });

    const receipt = chain.hold(({ call }) => call.kind === "receipt");
    await test.step("the wallet sends createCPU with exactly the deploy fee, and the page waits for X Layer", async () => {
      await create.getByRole("button", { name: "Create processor" }).click();
      await receipt.arrived;
      await expect(
        create.getByRole("heading", { name: "Sent to X Layer" }),
      ).toBeVisible();
      const [sent] = chain.tapeout.transactions();
      expect(sent?.to).toBe(getAddress(X_LAYER.factory));
      expect(sent?.from).toBe(wallet.account);
      expect(sent?.value).toBe(DEPLOY_FEE);
      const call = decodeFunctionData({
        abi: factoryAbi,
        data: sent?.data ?? "0x",
      });
      expect(call).toEqual({
        functionName: "createCPU",
        args: [
          "GateQuest",
          "GQ",
          "Parent circuits that GateQuest learners wire together from circuits other people published.",
          10_000n,
          0n,
        ],
      });
    });

    await test.step("every check passes once the receipt arrives", async () => {
      receipt.release();
      await expect(
        create.getByRole("heading", { name: "Created and verified" }),
      ).toBeVisible();
      await create.getByText("All 6 checks passed").click();
      const checks = create
        .getByRole("listitem")
        .filter({ hasText: /^(Passed|Failed):/ });
      await expect(checks).toHaveCount(6);
      await expect(checks.filter({ hasText: "Passed:" })).toHaveCount(6);
      await expect(
        create.locator(`[data-hex="${predicted.circuits}"]`).first(),
      ).toBeVisible();
      await expect(
        create.locator(`[data-hex="${predicted.transistors}"]`).first(),
      ).toBeVisible();
    });

    await test.step("the pin command names the createCPU transaction", async () => {
      const [sent] = chain.tapeout.transactions();
      await expect(
        page.getByRole("region", { name: "Pin the results" }),
      ).toContainText(
        `pnpm --filter @gatequest/content pin-seeds --processor-tx ${sent?.hash}`,
      );
    });

    await test.step("the same wallet mints 1 NAND for the protocol fee alone", async () => {
      const mint = page.getByRole("region", {
        name: "Mint 1 NAND (optional)",
      });
      await expect(mint).toContainText(
        "TapeOut's app reportedly lists an X Layer processor only once its supply cap is at least 10,000 and at least 1 transistor has been minted on it",
      );
      await mint.getByRole("button", { name: "Mint 1 NAND" }).click();
      await expect(
        mint.getByRole("heading", { name: "Review before you mint" }),
      ).toBeVisible();
      await expect(mint).toContainText("Mint payment0.00066 OKB exactly");
      await expect(mint).toContainText("Minted so far0 of 10,000");
      await mint.getByRole("button", { name: "Mint 1 NAND" }).click();
      await expect(
        mint.getByRole("heading", { name: "Minted and verified" }),
      ).toBeVisible();
      await expect(mint).toContainText("NAND you hold1");
      const sent = chain.tapeout.transactions()[1];
      expect(sent?.to).toBe(predicted.transistors);
      expect(sent?.value).toBe(PROTOCOL_FEE);
      expect(
        decodeFunctionData({ abi: transistorsAbi, data: sent?.data ?? "0x" }),
      ).toEqual({ functionName: "mint", args: [0n, 1n] });
    });
  });

  test("names the decline in the wallet and sends nothing", async ({
    page,
    chain,
    wallet,
  }) => {
    // #given a reviewed createCPU, and a user who will decline the wallet's prompt
    await page.goto("/setup/processor");
    const create = page.getByRole("region", { name: "Create the processor" });
    await create
      .getByRole("button", { name: "Create GateQuest's processor" })
      .click();
    await create.getByRole("button", { name: "Connect Test Wallet" }).click();
    await expect(
      create.getByRole("button", { name: "Create processor" }),
    ).toBeVisible();
    wallet.declineNext("eth_sendTransaction");
    // #when
    await create.getByRole("button", { name: "Create processor" }).click();
    // #then
    await expect(create.getByRole("alert")).toContainText(
      "You declined the request in your wallet. Nothing was sent.",
    );
    expect(chain.tapeout.transactions()).toEqual([]);
    await expect(
      create.getByRole("button", { name: "Create processor" }),
    ).toBeEnabled();
  });
});
