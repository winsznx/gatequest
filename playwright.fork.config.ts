import { defineConfig, devices } from "@playwright/test";

/**
 * The fork UI rehearsal (tests/fork/ui-rehearsal.spec.ts), kept out of `pnpm test:e2e`: it needs an
 * anvil fork of X Layer at FORK_RPC, and it builds and serves the app itself, twice, because the
 * processor its second build publishes to only exists once the first part has created it.
 *
 *   FORK_RPC=http://127.0.0.1:8717 pnpm exec playwright test -c playwright.fork.config.ts
 */
export default defineConfig({
  testDir: "tests/fork",
  timeout: 30 * 60_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
});
