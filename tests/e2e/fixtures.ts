import {
  test as base,
  expect,
  type Locator,
  type Page,
} from "@playwright/test";
import { endpointOf, FakeChain, type FakeChainOptions } from "./fake-chain";
import { FakeWallet, type FakeWalletOptions } from "./fake-wallet";

interface ChainFixtures {
  /** How the fake chain behaves; override per file or describe with test.use(). */
  chainOptions: FakeChainOptions;
  /** The fake X Layer every page of the test talks to. */
  chain: FakeChain;
  /** How the browser wallet behaves; override per file or describe with test.use(). */
  walletOptions: FakeWalletOptions;
  /**
   * A browser wallet that announces itself on every page of the test and sends to the fake chain.
   * Only tests that ask for it have one, so the others see a browser without a wallet.
   */
  wallet: FakeWallet;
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
  walletOptions: [{}, { option: true }],
  wallet: async ({ context, chain, walletOptions }, use) => {
    const wallet = new FakeWallet(chain, walletOptions);
    await wallet.install(context);
    await use(wallet);
  },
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

/** Opens hints one by one until the worked solution can be loaded, then loads it. */
export async function loadSolution(page: Page): Promise<void> {
  for (let step = 0; step < 8; step += 1) {
    const load = page.getByRole("button", {
      name: "Load the solution onto the board",
    });
    if (await load.isVisible()) {
      await load.click();
      return;
    }
    const solution = page.getByRole("button", {
      name: "Show the worked solution",
    });
    if (await solution.isVisible()) {
      await solution.click();
      continue;
    }
    await page
      .getByRole("button", { name: /^Show (a|the next) hint$/ })
      .click();
  }
  throw new Error("The worked solution never offered to load.");
}
