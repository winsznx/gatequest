import { expect, loadSolution, test } from "./fixtures";

test.describe("mission 3, the alarm beacon", () => {
  test.use({ reducedMotion: "reduce" });

  test("remembers the alarm across beats and matches the published LATCH circuit through step", async ({
    page,
  }) => {
    await page.goto("/play/beacon");
    await expect(
      page.getByRole("heading", { level: 1, name: "Alarm beacon" }),
    ).toBeVisible();
    const step = page.getByRole("button", { name: "Step one beat" });
    const toggle = (label: string) =>
      page.getByRole("switch", { name: new RegExp(label) }).first();

    await test.step("Step waits until Next beat has a signal", async () => {
      await expect(step).toBeDisabled();
    });

    await test.step("the worked solution passes all eight cases", async () => {
      await loadSolution(page);
      await page.getByRole("button", { name: "Run all cases" }).click();
      await expect(page.getByText("All 8 cases pass.").first()).toBeVisible();
    });

    await test.step("an alarm lights the beacon, and Keep lit holds it after the alarm stops", async () => {
      for (const label of ["Alarm", "Keep lit", "Beacon now"]) {
        if ((await toggle(label).getAttribute("aria-checked")) === "true") {
          await toggle(label).click();
        }
      }
      await toggle("Alarm").click();
      await step.click();
      await expect(toggle("Beacon now")).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await toggle("Alarm").click();
      await toggle("Keep lit").click();
      await step.click();
      await expect(toggle("Beacon now")).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await toggle("Keep lit").click();
      await step.click();
      await expect(toggle("Beacon now")).toHaveAttribute(
        "aria-checked",
        "false",
      );
    });

    await test.step("the board matches Remembrance Seal #2 on every case through step", async () => {
      await page
        .getByRole("button", { name: "Compare with X Layer reference" })
        .first()
        .click();
      await expect(
        page.getByText(
          "Your board's next beat matches the reference's step on all 8 cases.",
        ),
      ).toBeVisible();
      await expect(
        page.getByText("Every beat matches your board."),
      ).toBeVisible();
    });
  });
});
