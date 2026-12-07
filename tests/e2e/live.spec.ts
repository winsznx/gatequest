import { expect, test } from "@playwright/test";
import { causeSentence } from "./fixtures";

/**
 * The only spec that talks to the real X Layer RPCs. It is skipped unless E2E_LIVE=1:
 *
 *   E2E_LIVE=1 pnpm test:e2e --grep @live
 */
const AND = "AND #1 on GateSmith";
/** A block on X Layer mainnet from before this test was written, 2026-10-19. */
const EARLIER_BLOCK = 73_650_000;

function blockIn(text: string | null): number {
  const match = /returned [01] at block ([\d,]+)/.exec(text ?? "");
  return match?.[1] ? Number(match[1].replaceAll(",", "")) : Number.NaN;
}

test(
  "the module bench installs AND and follows X Layer mainnet's answers",
  { tag: "@live" },
  async ({ page }) => {
    test.skip(!process.env.E2E_LIVE, "Set E2E_LIVE=1 to read X Layer mainnet.");
    await page.goto("/bench");
    const strip = causeSentence(page);
    const result = page
      .getByRole("region", { name: "Loading gate" })
      .getByRole("region", { name: "X Layer result" });

    const started = Date.now();
    await page
      .getByRole("button", { name: `Install ${AND}`, exact: true })
      .click();
    await expect(strip).toHaveText(
      /^Sensor A=0 · Sensor B=0 → AND #1 on GateSmith returned 0 at block [\d,]+ → gate stays shut$/,
      { timeout: 20_000 },
    );
    const firstBlock = blockIn(await strip.textContent());
    expect(firstBlock).toBeGreaterThan(EARLIER_BLOCK);
    test.info().annotations.push({
      type: "first read",
      description: `block ${firstBlock}, ${Date.now() - started} ms from the click; ${await result.textContent()}`,
    });

    await page.getByRole("switch", { name: "Sensor A" }).click();
    await page.getByRole("switch", { name: "Sensor B" }).click();
    const toggled = Date.now();
    await expect(strip).toHaveText(
      /^Sensor A=1 · Sensor B=1 → AND #1 on GateSmith returned 1 at block [\d,]+ → gate opens$/,
      { timeout: 20_000 },
    );
    const secondBlock = blockIn(await strip.textContent());
    expect(secondBlock).toBeGreaterThanOrEqual(firstBlock);
    test.info().annotations.push({
      type: "read after toggling both sensors",
      description: `block ${secondBlock}, ${Date.now() - toggled} ms from the second toggle; ${await result.textContent()}`,
    });
  },
);
