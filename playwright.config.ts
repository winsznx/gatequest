import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests run against a production build served by `next start`, which keeps no dev
 * lock on apps/web, so they can run beside a developer's `next dev`. Every X Layer RPC call is
 * answered by tests/e2e/fake-chain.ts, except in specs tagged @live, which only run with
 * E2E_LIVE=1 and talk to the real chain.
 */
const PORT = Number(process.env.E2E_PORT ?? 3320);
const BASE_URL = `http://127.0.0.1:${PORT}`;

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
    baseURL: BASE_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 900 },
      },
    },
  ],
  webServer: {
    command: `pnpm --filter @gatequest/web exec next start --hostname 127.0.0.1 --port ${PORT}`,
    url: BASE_URL,
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: "ignore",
    stderr: "pipe",
  },
});
