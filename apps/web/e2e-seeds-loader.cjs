/**
 * A Turbopack loader for end-to-end builds only. next.config.ts applies it to the pinned seeds
 * file when GATEQUEST_E2E_SEEDS is set, and it hands back the synthetic seeds that file was read
 * from instead, as JSON text, which the seeds module's JSON import then parses.
 */
module.exports = function e2eSeedsLoader() {
  return this.getOptions().json;
};
