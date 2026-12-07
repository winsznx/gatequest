import { causeStrip, expect, test } from "./fixtures";

test.describe("CircuitVerse import", () => {
  test("imports the sample's XOR, finds it on X Layer byte for byte and opens it in the workshop", async ({
    page,
    chain,
  }) => {
    await page.goto("/import");
    await expect(
      page.getByRole("navigation", { name: "More" }).getByRole("link", {
        name: "Import",
      }),
    ).toHaveAttribute("aria-current", "page");

    await test.step("load the sample and pick the XOR output", async () => {
      await page.getByRole("button", { name: "Try the sample file" }).click();
      await expect(page.getByRole("radio", { name: /Main/ })).toBeChecked();
      await page.getByRole("checkbox", { name: "out6" }).check();
    });

    await test.step("the compiled netlist equals a curated module's pinned bytes", async () => {
      await expect(
        page.getByText(
          "Byte-for-byte the same netlist as XOR #1 on OnlyTestXLayer",
        ),
      ).toBeVisible();
      // Matching bytes is a local comparison; nothing has been read from the chain.
      expect(chain.evals()).toEqual([]);
    });

    await test.step("Open in workshop shows the circuit on a signal board", async () => {
      await page.getByRole("button", { name: "Open in workshop" }).click();
      await expect(page).toHaveURL(/\/play\/free$/);
      const board = page.getByRole("region", { name: "Signal board" });
      await expect(board).toBeVisible();
      await expect(
        page.getByRole("navigation", { name: "Main" }).getByRole("link", {
          name: "Play",
        }),
      ).toHaveAttribute("aria-current", "true");
      await board.getByRole("switch", { name: "inp1" }).click();
      await expect(causeStrip(page)).toContainText(
        "inp1=1 · inp2=0 → Circuit output 1 → out6 lamp on (local preview)",
      );
      await board.getByRole("switch", { name: "inp2" }).click();
      await expect(causeStrip(page)).toContainText(
        "inp1=1 · inp2=1 → Circuit output 0 → out6 lamp off (local preview)",
      );
    });
  });
});

test.describe("CircuitVerse import, after the first load", () => {
  test("keeps focus on the compare button when comparing stops", async ({
    page,
  }) => {
    await page.goto("/import");
    await page.getByRole("button", { name: "Try the sample file" }).click();
    await page.getByRole("checkbox", { name: "out6" }).check();
    const compare = page.getByRole("button", {
      name: /^Compare with X Layer reference XOR #1 on OnlyTestXLayer/,
    });
    await compare.click();
    await expect(
      page.getByText(/^X Layer returned the imported circuit's outputs/),
    ).toBeVisible();
    await page.getByRole("button", { name: "Stop comparing" }).focus();
    await page.keyboard.press("Enter");
    await expect(compare).toBeFocused();
  });

  test("offers another file or the sample, not the broken file back, when a file can't be read", async ({
    page,
  }) => {
    await page.goto("/import");
    await page.locator('input[type="file"]').setInputFiles({
      name: "broken.cv",
      mimeType: "application/json",
      buffer: Buffer.from("this is not a CircuitVerse project"),
    });
    await expect(page.getByText("This file isn't JSON.").first()).toBeVisible();
    const file = page.getByRole("region", { name: "File" });
    await expect(
      file.getByRole("button", { name: "Choose another file" }),
    ).toBeVisible();
    await expect(
      file.getByRole("button", { name: "Try the sample file" }),
    ).toBeVisible();
    await expect(
      file.getByRole("button", { name: "Download original file" }),
    ).toHaveCount(0);
  });
});
