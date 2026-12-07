import type { Locator, Page } from "@playwright/test";
import {
  findSeededComposition,
  GATEQUEST_PROCESSOR,
} from "../../packages/content/src/index";

const SEEDED_PRESS = findSeededComposition("press-interlock");

import { causeStrip, expect, loadSolution, test } from "./fixtures";

/** Picks a source in a list-mode menu with the keyboard: focus it, then type the option's start. */
async function chooseByKeyboard(
  page: Page,
  menu: Locator,
  option: string,
): Promise<void> {
  await menu.focus();
  await page.keyboard.type(option);
  await expect(menu.locator("option:checked")).toHaveText(option);
}

test.describe("mission 1, the loading gate", () => {
  // A passing run then leaves the machine on the last case instead of cycling through them.
  test.use({ reducedMotion: "reduce" });

  test("is wired from the list view by keyboard, passes every case and matches the X Layer reference", async ({
    page,
    chain,
  }) => {
    await page.goto("/play/loading-gate");
    await expect(
      page.getByRole("navigation", { name: "Main" }).getByRole("link", {
        name: "Play",
      }),
    ).toHaveAttribute("aria-current", "page");
    const board = page.getByRole("region", { name: "Wiring board" });

    await test.step("switch to the list view and add two NAND gates with N", async () => {
      await board.getByRole("button", { name: "List view" }).focus();
      await page.keyboard.press("Enter");
      await expect(
        board.getByRole("heading", { name: "Wiring list" }),
      ).toBeVisible();
      await page.keyboard.press("n");
      await page.keyboard.press("n");
      await expect(board.getByLabel("NAND 2 Input b")).toBeVisible();
    });

    await test.step("wire NAND 1 from both sensors and NAND 2 from NAND 1 into the gate", async () => {
      await chooseByKeyboard(
        page,
        board.getByLabel("NAND 1 Input a"),
        "Sensor A",
      );
      await chooseByKeyboard(
        page,
        board.getByLabel("NAND 1 Input b"),
        "Sensor B",
      );
      await chooseByKeyboard(
        page,
        board.getByLabel("NAND 2 Input a"),
        "NAND 1",
      );
      await chooseByKeyboard(
        page,
        board.getByLabel("NAND 2 Input b"),
        "NAND 1",
      );
      await chooseByKeyboard(page, board.getByLabel("Gate Input"), "NAND 2");
    });

    await test.step("Run all cases passes all four", async () => {
      await page.getByRole("button", { name: "Run all cases" }).focus();
      await page.keyboard.press("Enter");
      await expect(
        page.getByRole("region", { name: "Truth table" }),
      ).toContainText("All 4 cases pass.");
      await expect(
        page.getByRole("link", { name: "Next mission: Diverter" }),
      ).toHaveAttribute("href", "/play/diverter");
      expect(chain.evals()).toEqual([]);
    });

    const reference = page.getByRole("region", { name: "X Layer reference" });
    await test.step("the X Layer reference agrees on all four rows at one block", async () => {
      await reference
        .getByRole("button", { name: "Compare with X Layer reference" })
        .click();
      const rows = reference.getByRole("table").locator("tbody tr");
      await expect(rows).toHaveCount(4);
      await expect(rows.filter({ hasText: "Match" })).toHaveCount(4);
      await expect(reference).toContainText(
        "Your draft matches the reference on all 4 cases.",
      );
      await expect(reference).toContainText("73,700,001");
      expect(chain.evals().map((call) => call.inputs)).toEqual([
        "0x00",
        "0x01",
        "0x02",
        "0x03",
      ]);
      await expect(causeStrip(page)).toContainText(
        "Sensor A=1 · Sensor B=1 → Circuit output 1 → gate opens (local preview). AND #1 on GateSmith returned 1 at block 73,700,001, the same as your draft",
      );
    });

    await test.step("undoing a wire marks the comparison out of date", async () => {
      await board.getByRole("button", { name: "Undo" }).click();
      await expect(reference).toContainText("This comparison is out of date.");
      await expect(
        reference.getByRole("columnheader", { name: "Match" }),
      ).toHaveCount(0);
      await expect(causeStrip(page)).not.toContainText("X Layer");
    });
  });

  test("links to the next mission", async ({ page }) => {
    await page.goto("/play/loading-gate");
    await page
      .getByRole("navigation", { name: "Missions" })
      .getByRole("link", { name: "Mission 2: Diverter" })
      .click();
    await expect(page).toHaveURL(/\/play\/diverter$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "Diverter",
    );
    await expect(
      page
        .getByRole("navigation", { name: "Missions" })
        .getByRole("link", { name: "Mission 2: Diverter" }),
    ).toHaveAttribute("aria-current", "page");
  });
});

test.describe("the X Layer comparison", () => {
  test.use({ reducedMotion: "reduce" });

  test("keeps keyboard focus on its button from asking to answering", async ({
    page,
  }) => {
    await page.goto("/play/loading-gate");
    const reference = page.getByRole("region", { name: "X Layer reference" });
    await reference
      .getByRole("button", { name: "Compare with X Layer reference" })
      .focus();
    await page.keyboard.press("Enter");
    const again = reference.getByRole("button", { name: "Compare again" });
    await expect(again).toBeVisible();
    await expect(again).toBeFocused();
  });

  test("stops narrating a comparison as the board on screen once the draft changes", async ({
    page,
    chain,
  }) => {
    await page.goto("/play/loading-gate");
    await loadSolution(page);
    const reference = page.getByRole("region", { name: "X Layer reference" });
    const held = chain.hold(({ call }) => call.kind === "aggregate");
    await reference
      .getByRole("button", { name: "Compare with X Layer reference" })
      .click();
    await held.arrived;
    await expect(causeStrip(page)).toContainText("Comparing inputs 0x00");

    await page
      .getByRole("region", { name: "Wiring board" })
      .getByRole("button", { name: "Undo" })
      .click();
    await expect(causeStrip(page)).not.toContainText("Comparing");
    await expect(causeStrip(page)).not.toContainText("X Layer");
    await expect(reference).toContainText(
      "You changed your draft while this comparison was on its way.",
    );

    held.release();
    await expect(reference).toContainText("This comparison is out of date.");
  });
});

test.describe("the draft bar", () => {
  test.use({ reducedMotion: "reduce" });

  test("says the draft is not saved when this browser refuses to store it", async ({
    page,
  }) => {
    // Storage that takes a short value but refuses a whole draft, as a nearly full quota does.
    await page.addInitScript(() => {
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key: string, value: string): void {
        if (key.startsWith("gatequest:draft:") && value.length > 64) {
          throw new DOMException("full", "QuotaExceededError");
        }
        setItem.call(this, key, value);
      };
    });
    await page.goto("/play/loading-gate");
    await expect(page.getByText("Saved in this browser")).toBeVisible();
    await loadSolution(page);
    await expect(
      page.getByText(
        "Not saved: this browser refused to store your last change. Download the draft to keep it.",
      ),
    ).toBeVisible();
  });

  test("leaves a newer draft from another tab in place when this one comes back", async ({
    context,
    page,
  }) => {
    const board = (target: Page) =>
      target.getByRole("region", { name: "Wiring board" });
    const storedNands = (target: Page) =>
      target.evaluate(() => {
        const raw = localStorage.getItem("gatequest:draft:loading-gate");
        const draft = raw
          ? (JSON.parse(raw) as { circuit: { nodes: { kind: string }[] } })
          : null;
        return (
          draft?.circuit.nodes.filter((node) => node.kind === "NAND").length ??
          0
        );
      });

    await page.goto("/play/loading-gate");
    await board(page).getByRole("button", { name: "Add NAND" }).click();
    await expect.poll(() => storedNands(page)).toBe(1);
    await page
      .getByRole("navigation", { name: "Main" })
      .getByRole("link", { name: "Proof" })
      .click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Proof" }),
    ).toBeVisible();

    const other = await context.newPage();
    await other.goto("/play/loading-gate");
    await board(other).getByRole("button", { name: "Add NAND" }).click();
    await board(other).getByRole("button", { name: "Add NAND" }).click();
    await expect.poll(() => storedNands(other)).toBe(3);

    await page.goBack();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "Loading gate",
    );
    await page.waitForTimeout(500);
    expect(await storedNands(page)).toBe(3);
  });
});

test.describe("at 1280 by 800", () => {
  test.use({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });

  for (const mission of ["loading-gate", "diverter", "press", "half-adder"]) {
    test(`opens ${mission} with every terminal on the board`, async ({
      page,
    }) => {
      await page.goto(`/play/${mission}`);
      const wiring = page.getByRole("region", { name: "Wiring board" });
      await expect(
        wiring
          .getByRole("button", { name: "Add NAND" })
          .or(wiring.getByRole("button", { name: "Modules" })),
      ).toBeVisible();
      await expect(
        wiring.getByText(
          / off to the (left|right)\.| (above|below) the view\./,
        ),
      ).toHaveCount(0);
    });
  }

  test("keeps a focused control clear of the pinned strip", async ({
    page,
  }) => {
    await page.goto("/play/loading-gate");
    const download = page.getByRole("button", {
      name: "Download as GateQuest JSON",
    });
    for (let press = 0; press < 80; press += 1) {
      await page.keyboard.press("Tab");
      if (
        await download.evaluate((element) => element === document.activeElement)
      )
        break;
    }
    await expect(download).toBeFocused();
    const strip = await causeStrip(page).boundingBox();
    const box = await download.boundingBox();
    expect(strip).not.toBeNull();
    expect(box).not.toBeNull();
    if (strip && box) expect(box.y + box.height).toBeLessThanOrEqual(strip.y);
  });
});

test.describe("publishing before GateQuest's processor is pinned", () => {
  test.use({ reducedMotion: "reduce" });
  test.skip(
    GATEQUEST_PROCESSOR !== null,
    "GateQuest's processor is pinned in this build.",
  );

  test("compiles the press parent, offers publishing on CPU #0 beside the pinned press interlock", async ({
    page,
    chain,
  }) => {
    // #when the press parent compiles in the real build, which pins no processor
    await page.goto("/play/press");
    await loadSolution(page);
    // #then
    const compiled = page.getByRole("region", { name: "Compiled for X Layer" });
    await expect(compiled).toContainText("Matches your board on all 8 rows");
    await expect(compiled).toContainText(
      "Publish it on OnlyTestXLayer's processor from your own wallet.",
    );
    await expect(
      page.getByRole("button", { name: "Publish this parent circuit" }),
    ).toHaveCount(1);
    await expect(
      page.getByRole("region", { name: "Prepublished demo composition" }),
    ).toHaveCount(SEEDED_PRESS === null ? 0 : 1);
    expect(chain.journal).toEqual([]);
  });
});
