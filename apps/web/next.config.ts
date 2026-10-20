import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { NextConfig } from "next";

type TurbopackRules = NonNullable<
  NonNullable<NextConfig["turbopack"]>["rules"]
>;

/**
 * Builds other than the one GateQuest deploys, such as the end-to-end tests' seeded app or a fork
 * rehearsal's, go to their own folder (GATEQUEST_DIST_DIR, set for `next start` too), so the build
 * in .next is always the real one.
 */
const DEFAULT_DIST_DIR = ".next";
const distDir = process.env.GATEQUEST_DIST_DIR?.trim() || DEFAULT_DIST_DIR;

function isSeedsFile(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    "format" in value &&
    value.format === "gatequest-seeds/1"
  );
}

/**
 * GATEQUEST_E2E_SEEDS names a synthetic seeds file that replaces the pinned
 * packages/content/src/gatequest.generated.json in this build only, so the end-to-end tests can
 * run a prepublished parent the fake chain serves. Its processor and parents exist nowhere else,
 * so such a build is refused in .next, where it could be mistaken for the real app.
 */
function e2eSeedsRules(seedsFile: string | undefined): TurbopackRules {
  if (seedsFile === undefined || seedsFile.trim() === "") return {};
  if (
    resolve(import.meta.dirname, distDir) ===
    resolve(import.meta.dirname, DEFAULT_DIST_DIR)
  ) {
    throw new Error(
      "GATEQUEST_E2E_SEEDS builds synthetic seeds into the app, so build it into its own GATEQUEST_DIST_DIR, never .next.",
    );
  }
  const json = readFileSync(resolve(import.meta.dirname, seedsFile), "utf8");
  if (!isSeedsFile(JSON.parse(json))) {
    throw new Error(
      `GATEQUEST_E2E_SEEDS names ${seedsFile}, which is not a gatequest-seeds/1 file.`,
    );
  }
  return {
    // Matches the file name, and only the pinned seeds file has it.
    "gatequest.generated.json": {
      loaders: [
        {
          loader: resolve(import.meta.dirname, "e2e-seeds-loader.cjs"),
          // The contents, not the path, so a changed file never hits a cached build.
          options: { json },
        },
      ],
    },
  };
}

const nextConfig: NextConfig = {
  distDir,
  cacheComponents: true,
  partialPrefetching: true,
  reactCompiler: true,
  transpilePackages: [
    "@gatequest/circuitverse",
    "@gatequest/content",
    "@gatequest/logic",
    "@gatequest/tapeout",
  ],
  turbopack: {
    rules: {
      ...e2eSeedsRules(process.env.GATEQUEST_E2E_SEEDS),
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
