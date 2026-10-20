import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Runs rehearse-seed.ts and the unit tests of its helpers, nothing else. The repo's own
 * vitest.config.ts never includes scripts/, so `pnpm test` cannot reach a fork, and this config
 * cannot pick up the unit suites. Name a test file after the config to run only that file.
 */
export default defineConfig({
  test: {
    root: fileURLToPath(new URL("../..", import.meta.url)),
    include: [
      "scripts/chain-spike/rehearse-seed.ts",
      "scripts/chain-spike/*.test.ts",
    ],
    environment: "node",
  },
});
