import { getModule } from "../../packages/content/src/index";
import { expect, test } from "./fixtures";

const AND = getModule("and-gatesmith-1");

test.describe("landing page", () => {
  test("opens on a working machine that runs on a local preview until X Layer's table read lands", async ({
    page,
    chain,
  }) => {
    // #given the one table read is held at the fake chain
    const held = chain.hold(({ call }) => call.kind === "aggregate");
    // #when the landing page opens
    await page.goto("/");
    const hero = page.getByRole("region", { name: "Loading gate" });
    await held.arrived;
    // #then the gate runs on the local preview, and no chain label shows yet
    await expect(hero.locator('[data-source="pending"]')).toBeVisible();
    await expect(hero.locator('[data-origin="chain"]')).toHaveCount(0);
    held.release();
    await expect(hero.locator('[data-source="CHAIN_REFERENCE"]')).toBeVisible();
    await expect(hero).toContainText(/at block [\d,]+/);
  });

  test("reads the whole table once, however long the sensors cycle", async ({
    page,
    chain,
  }) => {
    // #when the hero cycles through three steps
    await page.goto("/");
    await expect(
      page
        .getByRole("region", { name: "Loading gate" })
        .locator('[data-source="CHAIN_REFERENCE"]'),
    ).toBeVisible();
    await page.waitForTimeout(5_000);
    // #then X Layer was asked once, for all four rows at one block
    const aggregates = chain.journal.filter(
      (entry) => entry.request.call.kind === "aggregate",
    );
    expect(aggregates).toHaveLength(1);
  });

  test("stops cycling once the visitor flips a sensor", async ({ page }) => {
    // #given
    await page.goto("/");
    const sensorA = page.getByRole("switch", { name: "Sensor A" });
    // #when
    await sensorA.click();
    const pinned = await sensorA.getAttribute("aria-checked");
    await page.waitForTimeout(3_600);
    // #then
    await expect(sensorA).toHaveAttribute("aria-checked", pinned ?? "");
  });

  test("tells the story in order, with the calls to action a judge needs", async ({
    page,
  }) => {
    // #when
    await page.goto("/");
    // #then
    const headings = page.getByRole("heading", { level: 2 });
    await expect(headings).toHaveText([
      "A circuit you finish in class stays stuck in its file.",
      "Wire it. Test it. Reuse it.",
      "Two strangers' circuits. One working adder.",
      "Every answer says where it came from.",
      "One link gives a whole class the lab.",
      "Make logic move.",
    ]);
    await expect(
      page.getByRole("heading", {
        level: 1,
        name: "Your class circuit, running a real machine.",
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Set up a class" }),
    ).toHaveAttribute("href", "/teach");
    await expect(
      page.getByRole("link", { name: "Check every read" }),
    ).toHaveAttribute("href", "/proof");
    await expect(page.getByText(`${AND.cpuName}`).first()).toBeVisible();
  });

  test("sends a link shared before the landing page to the module bench", async ({
    page,
  }) => {
    // #when
    await page.goto("/?module=xor-tapeout-1");
    // #then
    await expect(page).toHaveURL(/\/bench\?module=xor-tapeout-1$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Module bench" }),
    ).toBeVisible();
  });
});
