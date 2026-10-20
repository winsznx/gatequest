import {
  test as base,
  expect,
  type Locator,
  type Page,
} from "@playwright/test";
import { endpointOf, FakeChain, type FakeChainOptions } from "./fake-chain";

interface ChainFixtures {
  /** How the fake chain behaves; override per file or describe with test.use(). */
  chainOptions: FakeChainOptions;
  /** The fake X Layer every page of the test talks to. */
  chain: FakeChain;
}

/**
 * Deterministic tests: requests to the X Layer RPCs go to a fresh FakeChain, and any other
 * request that leaves the app's own server is refused, so nothing depends on the network.
 */
export const test = base.extend<ChainFixtures>({
  chainOptions: [{}, { option: true }],
  chain: [
    async ({ context, chainOptions, baseURL }, use) => {
      const app = new URL(baseURL ?? "http://127.0.0.1").origin;
      await context.route(
        (url) => url.origin !== app && endpointOf(url) === undefined,
        (route) => route.abort("blockedbyclient"),
      );
      const chain = new FakeChain(chainOptions);
      await chain.install(context);
      await use(chain);
    },
    { auto: true },
  ],
});

export { expect };

/** The cause-and-effect strip under a machine: narrate() for the machine on screen. */
export function causeStrip(page: Page): Locator {
  return page.getByRole("region", { name: "Cause and effect" });
}

/** The strip's sentence alone, without the button the home strip keeps beside it. */
export function causeSentence(page: Page): Locator {
  return causeStrip(page).locator("p").first();
}

/** "73,700,001": a block as the app prints it. */
export function grouped(block: bigint): string {
  return block.toLocaleString("en-US");
}
