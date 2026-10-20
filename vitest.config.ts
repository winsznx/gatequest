import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "packages/*/src/**/*.test.ts",
      "tests/oracle/**/*.test.ts",
      "apps/web/lib/**/*.test.ts",
      "apps/web/components/**/*.test.ts",
    ],
    environment: "node",
    // No test on this default needs more than about 0.2 s of CPU, but the suite shares the
    // machine with browsers, dev servers and other builds. At load 200+ a worker gets a few
    // percent of a core, and the 5 s default failed correct code.
    testTimeout: 30_000,
  },
});
