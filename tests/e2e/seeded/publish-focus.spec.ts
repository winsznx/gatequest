import { getAddress } from "viem";
import { expect, loadSolution, test } from "../fixtures";

/*
 * Keyboard and screen reader users never lose their place in a publish: a control whose own action
 * replaces it hands focus to its step's heading, and the panel that opened the wizard announces
 * how a publish ended while the wizard is closed, and hands focus on.
 */

test.describe("focus and announcements while publishing", () => {
  test.use({ reducedMotion: "reduce" });

  test("moves focus to the review's heading when Check again replaces its button", async ({
    page,
    chain,
    wallet,
  }) => {
    // #given a quote blocked by a factory upgraded to code GateQuest has not reviewed
    void wallet;
    chain.tapeout.changeFactoryImplementation(
      getAddress("0x00000000000000000000000000000000000c0ded"),
    );
    await page.goto("/play/press");
    await loadSolution(page);
    await page
      .getByRole("region", { name: "Compiled for X Layer" })
      .getByRole("button", { name: "Publish this parent circuit" })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Publish this parent circuit",
    });
    await dialog.getByRole("button", { name: "Connect Test Wallet" }).click();
    const checkAgain = dialog.getByRole("button", { name: "Check again" });
    await expect(checkAgain).toBeVisible();
    // #when
    chain.tapeout.restorePins();
    await checkAgain.focus();
    await page.keyboard.press("Enter");
    // #then
    await expect(
      dialog.getByRole("heading", { name: "Review before you publish" }),
    ).toBeFocused();
    await expect(
      dialog.getByRole("button", { name: "Publish parent circuit" }),
    ).toBeVisible();
  });

  test("announces a decline the wizard didn't see, and hands focus to the panel's next step", async ({
    page,
    wallet,
  }) => {
    // #given a prompt in the wallet, and a wizard the user closed while it waits
    await page.goto("/play/press");
    await loadSolution(page);
    const entry = page.getByRole("region", { name: "Compiled for X Layer" });
    await entry
      .getByRole("button", { name: "Publish this parent circuit" })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Publish this parent circuit",
    });
    await dialog.getByRole("button", { name: "Connect Test Wallet" }).click();
    const prompt = wallet.hold("eth_sendTransaction");
    wallet.declineNext("eth_sendTransaction");
    await dialog
      .getByRole("button", { name: "Publish parent circuit" })
      .click();
    await prompt.arrived;
    await page.keyboard.press("Escape");
    await expect(
      entry.getByRole("button", { name: "Back to the review" }),
    ).toBeFocused();
    // #when the user declines in the wallet
    prompt.release();
    // #then
    await expect(
      entry.getByRole("status").filter({
        hasText:
          "Not published: You declined the request in your wallet. Nothing was sent.",
      }),
    ).toHaveCount(1);
    await expect(
      entry.getByRole("button", { name: "Back to the review" }),
    ).toBeFocused();
  });

  test("moves focus to the wallet step's heading when Look again replaces its button", async ({
    page,
  }) => {
    // #given a browser without a wallet
    await page.goto("/play/press");
    await loadSolution(page);
    await page
      .getByRole("region", { name: "Compiled for X Layer" })
      .getByRole("button", { name: "Publish this parent circuit" })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Publish this parent circuit",
    });
    const lookAgain = dialog.getByRole("button", { name: "Look again" });
    await expect(lookAgain).toBeVisible();
    // #when
    await lookAgain.focus();
    await page.keyboard.press("Enter");
    // #then
    await expect(
      dialog.getByRole("heading", { name: "Choose a wallet" }),
    ).toBeFocused();
  });
});
