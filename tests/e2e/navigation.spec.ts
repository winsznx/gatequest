import { expect, test } from "./fixtures";

/** Which main navigation link each route marks, and how: the page itself, or a page inside its section. */
const ROUTES: { path: string; current: Record<string, "page" | "true"> }[] = [
  { path: "/", current: {} },
  { path: "/play/loading-gate", current: { Play: "page" } },
  { path: "/play/press", current: { Play: "true" } },
  { path: "/play/free", current: { Play: "true" } },
  { path: "/bench", current: { "Module bench": "page" } },
  { path: "/modules", current: { Modules: "page" } },
  {
    path: "/m/0x40dd85697dfBBa97887c6dD058d2396eDd83e826/1",
    current: { Modules: "true" },
  },
  { path: "/import", current: { Import: "page" } },
  { path: "/teach", current: { "For teachers": "page" } },
  { path: "/how", current: { "How it works": "page" } },
  { path: "/proof", current: { Proof: "page" } },
];

test.describe("main navigation", () => {
  for (const route of ROUTES) {
    test(`marks the current section on ${route.path}`, async ({ page }) => {
      await page.goto(route.path);
      const navs = {
        Main: ["Play", "For teachers", "How it works"],
        More: ["Modules", "Import", "Proof", "Module bench", "How it works"],
      } as const;
      for (const [name, labels] of Object.entries(navs)) {
        const nav = page.getByRole("navigation", { name });
        for (const label of labels) {
          const link = nav.getByRole("link", { name: label, exact: true });
          const expected = route.current[label];
          if (expected === undefined) {
            await expect(link).not.toHaveAttribute("aria-current");
          } else {
            await expect(link).toHaveAttribute("aria-current", expected);
          }
        }
      }
    });
  }
});

test.describe("moving between pages", () => {
  test("puts focus on the new page's heading, so the next Tab stays on that page", async ({
    page,
  }) => {
    await page.goto("/play/loading-gate");
    await page
      .getByRole("navigation", { name: "Missions" })
      .getByRole("link", { name: "Mission 2: Diverter" })
      .focus();
    await page.keyboard.press("Enter");
    const heading = page.getByRole("heading", { level: 1, name: "Diverter" });
    await expect(heading).toBeFocused();
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.hasFocus())).toBe(true);
    await expect(page.locator(":focus")).toBeVisible();
  });

  test("answers an unknown mission with a 404 page from the first request", async ({
    page,
  }) => {
    const response = await page.goto("/play/not-a-mission");
    expect(response?.status()).toBe(404);
    await expect(
      page.getByRole("heading", {
        level: 1,
        name: "There is no mission at this address",
      }),
    ).toBeVisible();
  });

  test("keeps the style guide, with its made-up chain values, out of production", async ({
    page,
  }) => {
    for (const route of ["/styleguide", "/styleguide/machines"]) {
      const response = await page.goto(route);
      expect(response?.status()).toBe(404);
    }
  });
});
