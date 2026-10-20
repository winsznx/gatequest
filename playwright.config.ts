import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests run against production builds served by `next start`, which keeps no dev
 * lock on apps/web, so they can run beside a developer's `next dev`. Every X Layer RPC call is
 * answered by tests/e2e/fake-chain.ts, except in specs tagged @live, which only run with
 * E2E_LIVE=1 and talk to the real chain.
 *
 * Two builds are served. The "chromium" project runs against the real build in .next, which pins
 * no GateQuest processor yet. The "seeded" project runs the specs in tests/e2e/seeded against the
 * build in .next-e2e (`pnpm --filter @gatequest/web build:e2e`), which pins the synthetic GateQuest
 * processor and prepublished parents of tests/e2e/data/gatequest-seeds.json in their place, so a
 * learner can publish to that processor and a guest can run its parents. `pnpm test:e2e` makes
 * both builds first.
 */
const PORT = Number(process.env.E2E_PORT ?? 3320);
const SEEDED_PORT = Number(process.env.E2E_SEEDED_PORT ?? PORT + 1);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const SEEDED_URL = `http://127.0.0.1:${SEEDED_PORT}`;
const SEEDED_SPECS = "seeded/**/*.spec.ts";

const browser = {
  ...devices["Desktop Chrome"],
  viewport: { width: 1440, height: 900 },
};

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: process.env.CI ? 2 : 4,
  reporter: [["list"]],
  use: {
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      testIgnore: SEEDED_SPECS,
      use: { ...browser, baseURL: BASE_URL },
    },
    {
      name: "seeded",
      testMatch: SEEDED_SPECS,
      use: { ...browser, baseURL: SEEDED_URL },
    },
  ],
  webServer: [
    {
      command: `pnpm --filter @gatequest/web exec next start --hostname 127.0.0.1 --port ${PORT}`,
      url: BASE_URL,
      reuseExistingServer: false,
      timeout: 60_000,
      stdout: "ignore",
      stderr: "pipe",
    },
    {
      command: `pnpm --filter @gatequest/web exec next start --hostname 127.0.0.1 --port ${SEEDED_PORT}`,
      env: { GATEQUEST_DIST_DIR: ".next-e2e" },
      url: SEEDED_URL,
      reuseExistingServer: false,
      timeout: 60_000,
      stdout: "ignore",
      stderr: "pipe",
    },
  ],
});
