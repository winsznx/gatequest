import type { Locator, Page } from "@playwright/test";
import { decodeFunctionData } from "viem";
import { GATEQUEST_PROCESSOR } from "../../packages/content/src/index";
import { factoryAbi, transistorsAbi } from "../../packages/tapeout/src/index";
import type { FakeChain } from "./fake-chain";
import { expect, test } from "./fixtures";

/*
 * On /setup/processor a createCPU or a mint the wallet sent is never forgotten or offered again:
 * not when the wallet switches networks while its prompt is open, not when the processor is
 * checked again while a mint waits, and not across a reload.
 */

async function reviewCreate(page: Page, walletName: string): Promise<Locator> {
  await page.goto("/setup/processor");
  const create = page.getByRole("region", { name: "Create the processor" });
  await create
    .getByRole("button", { name: "Create GateQuest's processor" })
    .click();
  await create.getByRole("button", { name: `Connect ${walletName}` }).click();
  await expect(
    create.getByRole("button", { name: "Create processor" }),
  ).toBeEnabled();
  return create;
}

function callsTo(chain: FakeChain, name: "createCPU" | "mint"): string[] {
  return chain.tapeout.transactions().flatMap((tx) => {
    try {
      const { functionName } = decodeFunctionData({
        abi: name === "createCPU" ? factoryAbi : transistorsAbi,
        data: tx.data,
      });
      return functionName === name ? [tx.hash] : [];
    } catch {
      // A transaction to the other contract does not decode with this one's ABI.
      return [];
    }
  });
}

test.describe("setting up GateQuest's processor, safely", () => {
  test.use({ reducedMotion: "reduce" });
  test.skip(
    GATEQUEST_PROCESSOR !== null,
    "GateQuest's processor is pinned, so /setup/processor offers no createCPU.",
  );

  test.describe("with a wallet that has a network per site", () => {
    test.use({
      walletOptions: { bindsToArrivalChain: true, lookUp: "current-chain" },
    });

    test("verifies a createCPU the user approved after switching networks, and offers no second one", async ({
      page,
      chain,
      wallet,
    }) => {
      // #given a prompt the user leaves open while they switch the wallet to Ethereum
      const create = await reviewCreate(page, "Test Wallet");
      const prompt = wallet.hold("eth_sendTransaction");
      await create.getByRole("button", { name: "Create processor" }).click();
      await prompt.arrived;
      wallet.switchTo(1);
      // #when
      prompt.release();
      // #then
      await expect(
        create.getByRole("heading", { name: "Created and verified" }),
      ).toBeVisible();
      await expect(
        create.getByRole("button", { name: "Create processor" }),
      ).toHaveCount(0);
      expect(callsTo(chain, "createCPU")).toHaveLength(1);
    });
  });

  test("shows the processor it created after a reload, with its pin command, instead of offering another", async ({
    page,
    chain,
    wallet,
  }) => {
    // #given a verified createCPU
    void wallet;
    const create = await reviewCreate(page, "Test Wallet");
    await create.getByRole("button", { name: "Create processor" }).click();
    await expect(
      create.getByRole("heading", { name: "Created and verified" }),
    ).toBeVisible();
    const [hash] = callsTo(chain, "createCPU");
    // #when the page is opened again before the processor is pinned
    await page.reload();
    // #then
    await expect(
      create.getByRole("heading", { name: "Created and verified" }),
    ).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Pin the results" }),
    ).toContainText(
      `pnpm --filter @gatequest/content pin-seeds --processor-tx ${hash}`,
    );
    await expect(
      create.getByRole("button", { name: "Create GateQuest's processor" }),
    ).toHaveCount(0);
    expect(callsTo(chain, "createCPU")).toHaveLength(1);
  });

  test("keeps a mint under way while the processor is checked again", async ({
    page,
    chain,
    wallet,
  }) => {
    // #given createCPU is mined, but one read behind its checks fails
    void wallet;
    const create = await reviewCreate(page, "Test Wallet");
    const createReceipt = chain.hold(({ call }) => call.kind === "receipt");
    await create.getByRole("button", { name: "Create processor" }).click();
    await createReceipt.arrived;
    chain.setFailure(({ call }) =>
      call.kind === "other" && call.method === "eth_getCode"
        ? { kind: "http", status: 500 }
        : undefined,
    );
    createReceipt.release();
    await expect(
      create.getByRole("heading", { name: "Created, but a check failed" }),
    ).toBeVisible();
    chain.setFailure(undefined);
    const [createHash] = callsTo(chain, "createCPU");
    // #and a mint the wallet sent, whose receipt X Layer has not served yet
    const mint = page.getByRole("region", { name: "Mint 1 NAND (optional)" });
    await mint.getByRole("button", { name: "Mint 1 NAND" }).click();
    await expect(
      mint.getByRole("heading", { name: "Review before you mint" }),
    ).toBeVisible();
    await expect(
      mint.getByRole("button", { name: "Mint 1 NAND" }),
    ).toBeEnabled();
    const mintReceipt = chain.hold(
      ({ call }) =>
        call.kind === "receipt" &&
        call.hash.toLowerCase() !== createHash?.toLowerCase(),
    );
    await mint.getByRole("button", { name: "Mint 1 NAND" }).click();
    await mintReceipt.arrived;
    const [mintHash] = callsTo(chain, "mint");
    // #when the processor is checked again, as its result invites
    await create.getByRole("button", { name: "Check again" }).click();
    await expect(
      create.getByRole("heading", { name: "Created and verified" }),
    ).toBeVisible();
    // #then the mint is still there with its hash, and is verified once X Layer answers
    await expect(mint.locator(`[data-hex="${mintHash}"]`)).toBeVisible();
    mintReceipt.release();
    await expect(
      mint.getByRole("heading", { name: "Minted and verified" }),
    ).toBeVisible();
    expect(callsTo(chain, "mint")).toHaveLength(1);
  });

  test("hands focus back to the create button when the user cancels", async ({
    page,
    wallet,
  }) => {
    // #given
    void wallet;
    const create = await reviewCreate(page, "Test Wallet");
    // #when
    await create.getByRole("button", { name: "Cancel" }).click();
    // #then
    await expect(
      create.getByRole("button", { name: "Create GateQuest's processor" }),
    ).toBeFocused();
  });
});
