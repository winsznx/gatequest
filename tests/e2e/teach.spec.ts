import type { Browser, Page } from "@playwright/test";
import { expect, loadSolution, test } from "./fixtures";

/** Opens the assignment link as a new student in a fresh browser profile and returns their progress code. */
async function studentCode(
  browser: Browser,
  link: string,
  nickname: string,
  solve: boolean,
): Promise<string> {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  await page.goto(link);
  const assignment = page.getByRole("region", {
    name: "Digital logic, period 3",
  });
  await expect(assignment).toContainText("due");
  await page.getByRole("button", { name: "Run all cases" }).click();
  if (solve) {
    await loadSolution(page);
    await page.getByRole("button", { name: "Run all cases" }).click();
    await expect(
      assignment.getByRole("link", { name: /Loading gate.*passed/ }),
    ).toBeVisible();
  }
  await assignment.getByLabel("Name your teacher knows you by").fill(nickname);
  await assignment.getByRole("button", { name: "Make progress code" }).click();
  const code = (await page.getByTestId("progress-code").textContent()) ?? "";
  await context.close();
  return code.trim();
}

async function makeClass(page: Page): Promise<string> {
  await page.goto("/teach");
  await page.getByLabel("Class name").fill("Digital logic, period 3");
  await page.getByLabel("Due date (optional)").fill("2026-12-14");
  await page.getByRole("button", { name: "Make class" }).click();
  const link = await page.getByTestId("assignment-link").textContent();
  expect(link).toMatch(/\/play\/loading-gate\?class=[A-Z2-9]{6}&/);
  return link ?? "";
}

test.describe("teacher studio", () => {
  test("collects progress codes from two students and summarizes the class", async ({
    page,
    browser,
  }) => {
    const link = await makeClass(page);
    const otter = await studentCode(browser, link, "Otter", true);
    const heron = await studentCode(browser, link, "Heron", false);

    await page
      .getByRole("textbox", { name: "Progress codes", exact: true })
      .fill(`${otter}\n${heron}\nGQP1.broken.code`);
    await page.getByRole("button", { name: "Add codes" }).click();
    await expect(page.getByText("Added Otter.")).toBeVisible();
    await expect(page.getByText("Added Heron.")).toBeVisible();
    await expect(
      page.getByText("This code is damaged or incomplete."),
    ).toBeVisible();

    const loadingGate = page.getByRole("article").filter({
      hasText: "1. Loading gate",
    });
    await expect(loadingGate).toContainText("1/2");
    await expect(loadingGate).toContainText("Sensor A=0, Sensor B=0");
    const rows = page.getByRole("row");
    await expect(rows.filter({ hasText: "Otter" })).toContainText("Passed");
    await expect(rows.filter({ hasText: "Heron" })).toContainText("Not yet");
  });

  test("rejects a progress code made for another class", async ({
    page,
    browser,
  }) => {
    const first = await makeClass(page);
    const code = await studentCode(browser, first, "Otter", false);
    await page.getByRole("button", { name: "New class" }).click();
    await page.getByLabel("Class name").fill("Another class");
    await page.getByRole("button", { name: "Make class" }).click();
    await page
      .getByRole("textbox", { name: "Progress codes", exact: true })
      .fill(code);
    await page.getByRole("button", { name: "Add codes" }).click();
    await expect(
      page.getByText(/This code is for class [A-Z2-9]{6}, not/),
    ).toBeVisible();
    await expect(page.getByRole("row")).toHaveCount(0);
  });
});
