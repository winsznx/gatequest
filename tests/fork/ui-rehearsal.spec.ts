import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  type BrowserContext,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";
import {
  type Address,
  decodeEventLog,
  decodeFunctionResult,
  encodeFunctionData,
  getAddress,
  type Hex,
  numberToHex,
  toEventSelector,
} from "viem";
import {
  circuitsAbi,
  endpointsNetwork,
  factoryAbi,
  transistorsAbi,
  X_LAYER,
} from "../../packages/tapeout/src/index";
import {
  rehearsalEvidencePath,
  writeNewFile,
} from "../../scripts/chain-spike/evidence-file";
import {
  type AccountFork,
  type FreshAccount,
  prepareFreshAccounts,
} from "../../scripts/chain-spike/rehearsal-accounts";
import { endpointOf } from "../e2e/fake-chain";
import { FakeWallet, type WalletNetwork } from "../e2e/fake-wallet";
import { loadSolution } from "../e2e/fixtures";

/*
 * The fork UI rehearsal: GateQuest's processor is created on /setup/processor and the press
 * mission's parent is published from its workshop, both through the real app in a real browser,
 * against an anvil fork of X Layer mainnet. The app is built twice into apps/web/.next-fork with
 * the development settings that send publish quotes and confirmations to the fork
 * (NEXT_PUBLIC_PUBLISH_RPC_URL plus the explicit NEXT_PUBLIC_PUBLISH_ALLOW_LOCAL_FORK=1), the
 * second time with NEXT_PUBLIC_PUBLISH_TARGET_CPU naming the processor the first part created. A
 * Playwright-injected EIP-6963 wallet hands every transaction to anvil from a synthetic address
 * nobody holds a key for, which anvil impersonates. The browser's requests to X Layer's own
 * endpoints are refused and counted. Everything is written to a new
 * evidence/chain/fork-ui-rehearsal-<UTC start>.json, labelled as fork data, and the fork is
 * reverted at the end.
 *
 *   UPSTREAM=https://rpc.xlayer.tech PORT=8718 node scripts/chain-spike/rpc-retry-proxy.mjs &
 *   anvil --silent --fork-url http://127.0.0.1:8718 --chain-id 196 --port 8717 --no-rate-limit &
 *   FORK_RPC=http://127.0.0.1:8717 pnpm exec playwright test -c playwright.fork.config.ts
 *
 * Start anvil with --silent: its banner lists its dev accounts' private keys, which a log would keep.
 */

const FORK_RPC = process.env.FORK_RPC ?? "";
const APP_PORT = Number(process.env.FORK_APP_PORT ?? 3330);
const APP_URL = `http://127.0.0.1:${APP_PORT}`;
const ROOT = resolve(import.meta.dirname, "../..");
const WEB = resolve(ROOT, "apps/web");
const NEXT = resolve(WEB, "node_modules/.bin/next");
const DIST_DIR = ".next-fork";
/** Enough for the deploy fee, a mint, a tape-out and their gas, several times over. */
const FUND_WEI = 10n ** 18n;
/** A quote reads through anvil, which fetches mainnet state through the relay on first use. */
const CHAIN_STEP_MS = 240_000;
const ROLE = "fork-ui-wallet";

let requestId = 0;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isHex(value: unknown): value is Hex {
  return typeof value === "string" && /^0x[0-9a-fA-F]*$/.test(value);
}

function hex(value: unknown, what: string): Hex {
  if (!isHex(value)) throw new Error(`${what} is not hex: ${String(value)}`);
  return value;
}

async function fork(
  method: string,
  params: readonly unknown[] = [],
): Promise<unknown> {
  requestId += 1;
  const response = await fetch(FORK_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params }),
    signal: AbortSignal.timeout(CHAIN_STEP_MS),
  });
  const body: unknown = await response.json();
  if (!isRecord(body)) throw new Error(`${method}: no JSON-RPC answer`);
  if (isRecord(body.error)) {
    throw new Error(`${method} failed: ${String(body.error.message)}`);
  }
  return body.result;
}

/** What anvil_nodeInfo says about the fork, after checking it is a local fork of chain 196. */
async function forkFacts(): Promise<Record<string, unknown>> {
  if (endpointsNetwork([FORK_RPC]) !== "local-fork") {
    throw new Error(`FORK_RPC must be a local anvil node, got ${FORK_RPC}`);
  }
  const info = await fork("anvil_nodeInfo");
  const chainId = Number(BigInt(hex(await fork("eth_chainId"), "eth_chainId")));
  const forkConfig = isRecord(info) ? info.forkConfig : undefined;
  if (chainId !== X_LAYER.chainId || !isRecord(forkConfig)) {
    throw new Error(`${FORK_RPC} is not an anvil fork of X Layer (chain 196)`);
  }
  return {
    rpc: FORK_RPC,
    client: String(await fork("web3_clientVersion")),
    chainId,
    forkUrl: forkConfig.forkUrl,
    forkBlockNumber: forkConfig.forkBlockNumber,
    hardFork: isRecord(info) ? info.hardFork : null,
  };
}

const accounts: AccountFork = {
  async readState(address) {
    const [balance, nonce, code] = await Promise.all([
      fork("eth_getBalance", [address, "latest"]),
      fork("eth_getTransactionCount", [address, "latest"]),
      fork("eth_getCode", [address, "latest"]),
    ]);
    return {
      balanceWei: BigInt(hex(balance, "eth_getBalance")),
      nonce: Number(BigInt(hex(nonce, "eth_getTransactionCount"))),
      code: hex(code, "eth_getCode"),
    };
  },
  async fund(address, wei) {
    await fork("anvil_setBalance", [address, numberToHex(wei)]);
  },
  async impersonate(address) {
    await fork("anvil_impersonateAccount", [address]);
  },
};

/** The wallet's network: anvil, which sends from the impersonated account. */
function anvilNetwork(sent: Hex[]): WalletNetwork {
  return {
    chainId: () => X_LAYER.chainId,
    async request(method, params) {
      const result = await fork(method, params);
      if (method === "eth_sendTransaction") sent.push(hex(result, method));
      return result;
    },
  };
}

function build(settings: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {
    NEXT_PUBLIC_PUBLISH_RPC_URL: FORK_RPC,
    NEXT_PUBLIC_PUBLISH_ALLOW_LOCAL_FORK: "1",
    ...settings,
  };
  const inherited = { ...process.env };
  delete inherited.NEXT_PUBLIC_PUBLISH_TARGET_CPU;
  delete inherited.GATEQUEST_E2E_SEEDS;
  const started = Date.now();
  execFileSync(NEXT, ["build"], {
    cwd: WEB,
    env: { ...inherited, ...env, GATEQUEST_DIST_DIR: DIST_DIR },
    stdio: "pipe",
    maxBuffer: 64 * 1024 * 1024,
  });
  return { ...env, distDir: DIST_DIR, buildMs: String(Date.now() - started) };
}

/** `next start` on the fork build; resolves once it serves pages. */
async function serve(): Promise<ChildProcess> {
  const server = spawn(
    NEXT,
    ["start", "--hostname", "127.0.0.1", "--port", String(APP_PORT)],
    {
      cwd: WEB,
      env: { ...process.env, GATEQUEST_DIST_DIR: DIST_DIR },
      stdio: "ignore",
    },
  );
  const deadline = Date.now() + 60_000;
  for (;;) {
    const answered = await fetch(APP_URL).then(
      (response) => response.ok,
      () => false,
    );
    if (answered) return server;
    if (Date.now() > deadline) {
      server.kill();
      throw new Error(`next start did not answer on ${APP_URL}`);
    }
    await sleep(250);
  }
}

async function stop(server: ChildProcess | null): Promise<void> {
  if (server === null || server.exitCode !== null) return;
  const exited = new Promise((done) => server.once("exit", done));
  server.kill("SIGTERM");
  await exited;
}

interface BrowserLog {
  /** Requests the page sent to X Layer's own RPC endpoints, which are refused. */
  xLayerRequests: string[];
  /** Requests to any origin but the app and the fork, which are refused too. */
  otherRequests: string[];
}

/** A browser context with the wallet in it, that reaches only the app and the fork. */
async function walletContext(
  context: BrowserContext,
  account: Address,
  sent: Hex[],
  log: BrowserLog,
): Promise<FakeWallet> {
  const allowed = new Set([new URL(APP_URL).origin, new URL(FORK_RPC).origin]);
  await context.route(
    (url) => !allowed.has(url.origin),
    (route) => {
      const url = new URL(route.request().url());
      (endpointOf(url) === undefined
        ? log.otherRequests
        : log.xLayerRequests
      ).push(url.href);
      return route.abort("blockedbyclient");
    },
  );
  const wallet = new FakeWallet(anvilNetwork(sent), {
    name: "Rehearsal Wallet",
    account,
    chainId: X_LAYER.chainId,
  });
  await wallet.install(context);
  return wallet;
}

/** Every term and value of the description lists in `scope`; hex values in full. */
async function factsOf(scope: Locator): Promise<Record<string, string>> {
  return scope.locator("dl").evaluateAll((lists) => {
    const facts: Record<string, string> = {};
    for (const list of lists) {
      for (const term of list.querySelectorAll("dt")) {
        const value = term.nextElementSibling;
        const hexes = [...(value?.querySelectorAll("[data-hex]") ?? [])].map(
          (node) => node.getAttribute("data-hex") ?? "",
        );
        // Copy buttons, their tooltips and screen-reader hints are not part of the value.
        const shown = value?.cloneNode(true);
        if (shown instanceof Element) {
          for (const extra of shown.querySelectorAll(
            'button, [role="tooltip"], .sr-only',
          )) {
            extra.remove();
          }
        }
        const text = (shown?.textContent ?? "").replace(/\s+/g, " ").trim();
        facts[(term.textContent ?? "").trim()] =
          hexes.length > 0 ? `${text} [${hexes.join(", ")}]` : text;
      }
    }
    return facts;
  });
}

/**
 * The checks a result step lists: outcome, what passing means, and what the chain returned. The
 * list sits in a disclosure that starts closed when every check passed, so it is read hidden too.
 */
async function checksOf(
  scope: Locator,
): Promise<{ outcome: string; title: string; detail: string }[]> {
  return scope
    .getByRole("listitem", { includeHidden: true })
    .filter({ hasText: /^(Passed|Failed|Skipped):/ })
    .evaluateAll((items) =>
      items.map((item) => {
        const [summary, detail] = [...item.querySelectorAll("p")].map((p) =>
          (p.textContent ?? "").replace(/\s+/g, " ").trim(),
        );
        const [outcome = "", title = ""] = (summary ?? "").split(/:\s(.*)/s);
        return { outcome, title, detail: detail ?? "" };
      }),
    );
}

/** The fork banner, which every publishing view must show while the app reads from a fork. */
function forkBanner(scope: Page | Locator): Locator {
  return scope
    .locator("[data-tone]")
    .filter({ hasText: "Local fork of X Layer" })
    .first();
}

interface MinedFacts {
  hash: Hex;
  status: string;
  blockNumber: string;
  gasUsed: string;
  effectiveGasPrice: string;
  logs: { address: Address; topics: Hex[]; data: Hex }[];
}

async function minedFacts(hash: Hex): Promise<MinedFacts> {
  const receipt = await fork("eth_getTransactionReceipt", [hash]);
  if (!isRecord(receipt) || !Array.isArray(receipt.logs)) {
    throw new Error(`no receipt for ${hash} on the fork`);
  }
  return {
    hash,
    status: String(receipt.status),
    blockNumber: BigInt(hex(receipt.blockNumber, "blockNumber")).toString(),
    gasUsed: BigInt(hex(receipt.gasUsed, "gasUsed")).toString(),
    effectiveGasPrice: BigInt(
      hex(receipt.effectiveGasPrice, "effectiveGasPrice"),
    ).toString(),
    logs: receipt.logs.flatMap((log) =>
      isRecord(log) && Array.isArray(log.topics)
        ? [
            {
              address: getAddress(hex(log.address, "log address")),
              topics: log.topics.map((topic) => hex(topic, "topic")),
              data: hex(log.data, "log data"),
            },
          ]
        : [],
    ),
  };
}

/** The logs `address` emitted with `eventName`'s signature, which the receipt may hold among others. */
function eventsOf(
  mined: MinedFacts,
  address: Address,
  abi: typeof circuitsAbi | typeof factoryAbi,
  eventName: "TapedOut" | "CPUCreated",
): MinedFacts["logs"] {
  const item = abi.find(
    (entry) => entry.type === "event" && entry.name === eventName,
  );
  if (item?.type !== "event") throw new Error(`no ${eventName} in the ABI`);
  const signature = toEventSelector(item);
  return mined.logs.filter(
    (entry) => entry.address === address && entry.topics[0] === signature,
  );
}

/** How many times the rehearsal asks again after the fork was too slow, as a learner would. */
const MAX_ATTEMPTS = 6;
/** Playwright's error messages colour their text; the evidence keeps the words. */
const TERMINAL_COLOUR = new RegExp(
  `${String.fromCharCode(27)}\\[[0-9;]*m`,
  "g",
);

/** A step the page had to be asked again, and what it said before. */
interface Retry {
  step: string;
  said: string;
}

function squash(text: string | null): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

/**
 * Waits until the review offers `ready`, the button that hands the transaction to the wallet. A
 * cold anvil fetches mainnet state through the relay on first use, and a read slower than the
 * browser's 10 s per-attempt timeout ends the quote with the fork's "didn't answer in time" copy.
 * The rehearsal then presses Check again, as a learner would, and records what the page said.
 */
async function quoteReady(
  scope: Locator,
  ready: Locator,
  step: string,
  retries: Retry[],
): Promise<void> {
  const failed = scope
    .getByRole("alert")
    .filter({ hasText: "GateQuest couldn't finish the quote" });
  for (let attempt = 1; ; attempt += 1) {
    await expect(ready.or(failed)).toBeVisible({ timeout: CHAIN_STEP_MS });
    if (await ready.isVisible()) return;
    const said = squash(await failed.textContent());
    if (attempt >= MAX_ATTEMPTS) {
      throw new Error(`${step}: the quote never finished. ${said}`);
    }
    retries.push({ step, said });
    await scope.getByRole("button", { name: "Check again" }).click();
  }
}

/** Waits for the verified result; a result with a failed read is checked again the same way. */
async function resultVerified(
  scope: Locator,
  verified: string,
  unverified: string,
  step: string,
  retries: Retry[],
): Promise<void> {
  const done = scope.getByRole("heading", { name: verified });
  const short = scope.getByRole("heading", { name: unverified });
  for (let attempt = 1; ; attempt += 1) {
    await expect(done.or(short)).toBeVisible({ timeout: CHAIN_STEP_MS });
    if (await done.isVisible()) return;
    const said = squash(await scope.innerText());
    if (attempt >= MAX_ATTEMPTS) {
      throw new Error(`${step}: a check kept failing. ${said}`);
    }
    retries.push({ step, said });
    await scope.getByRole("button", { name: "Check again" }).click();
  }
}

function bigintsAsStrings(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value;
}

test("creates GateQuest's processor and publishes the press parent through the app on an anvil fork", async ({
  browser,
}) => {
  test.skip(FORK_RPC === "", "Set FORK_RPC to a local anvil fork of X Layer.");
  const startedAt = new Date().toISOString();
  const evidence: Record<string, unknown> = {
    format: "gatequest-fork-ui-rehearsal/1",
    statement:
      "Fork data. Everything below happened on a local anvil fork of X Layer mainnet, driven through the GateQuest app in a Chromium browser with a test wallet that sent every transaction from an address anvil impersonated. No processor, circuit, mint or transaction recorded here exists on X Layer, and none of it was signed with a key.",
    startedAt,
    outcome: "running",
  };
  const sent: Hex[] = [];
  const retries: Retry[] = [];
  const log: BrowserLog = { xLayerRequests: [], otherRequests: [] };
  let server: ChildProcess | null = null;
  let snapshot: unknown = null;

  try {
    evidence.fork = await forkFacts();
    snapshot = await fork("evm_snapshot");
    const [wallet]: FreshAccount<typeof ROLE>[] = await prepareFreshAccounts(
      accounts,
      [ROLE],
      FUND_WEI,
    );
    if (wallet === undefined) throw new Error("no rehearsal account");
    evidence.wallet = {
      ...wallet,
      impersonatedOnFork: true,
      how: "A Playwright-injected EIP-6963 wallet (tests/e2e/fake-wallet.ts) handed every eth_sendTransaction to anvil from this impersonated address. It holds no key and signed nothing.",
    };
    const builds: Record<string, string>[] = [];
    evidence.builds = builds;

    // ------------------------------------------------------------------ the processor
    builds.push({ phase: "setup", ...build({}) });
    server = await serve();
    const setupContext = await browser.newContext();
    const setupWallet = await walletContext(
      setupContext,
      wallet.address,
      sent,
      log,
    );
    const page = await setupContext.newPage();
    await page.goto(`${APP_URL}/setup/processor`);
    await expect(forkBanner(page)).toBeVisible();
    const lead = await page.locator("main header p").first().textContent();
    const create = page.getByRole("region", { name: "Create the processor" });
    await create
      .getByRole("button", { name: "Create GateQuest's processor" })
      .click();
    await expect(forkBanner(create)).toBeVisible();
    await create
      .getByRole("button", { name: `Connect ${setupWallet.name}` })
      .click();
    await quoteReady(
      create,
      create.getByRole("button", { name: "Create processor" }),
      "createCPU quote",
      retries,
    );
    const createReview = await factsOf(create);
    await create.getByRole("button", { name: "Create processor" }).click();
    await resultVerified(
      create,
      "Created and verified",
      "Created, but a check failed",
      "createCPU confirmation",
      retries,
    );
    const createResult = await factsOf(create);
    const createChecks = await checksOf(create);
    const createHash = sent[0];
    if (createHash === undefined) throw new Error("createCPU was not sent");
    const createMined = await minedFacts(createHash);
    const created = eventsOf(
      createMined,
      getAddress(X_LAYER.factory),
      factoryAbi,
      "CPUCreated",
    )
      .map((entry) =>
        decodeEventLog({
          abi: factoryAbi,
          eventName: "CPUCreated",
          data: entry.data,
          topics: [entry.topics[0] ?? "0x", ...entry.topics.slice(1)],
        }),
      )
      .at(0);
    if (created?.eventName !== "CPUCreated") {
      throw new Error("createCPU emitted no CPUCreated on the fork");
    }
    const processor = getAddress(created.args.circuits);
    expect(createResult.Processor).toContain(processor);
    evidence.processor = {
      pageLead: lead,
      forkBannerShown: true,
      review: createReview,
      result: createResult,
      checks: createChecks,
      receipt: createMined,
      cpuCreated: created.args,
    };

    const mint = page.getByRole("region", { name: "Mint 1 NAND (optional)" });
    await mint.getByRole("button", { name: "Mint 1 NAND" }).click();
    await expect(
      mint.getByRole("heading", { name: "Review before you mint" }),
    ).toBeVisible();
    await quoteReady(
      mint,
      mint.getByRole("button", { name: "Mint 1 NAND" }),
      "mint quote",
      retries,
    );
    const mintReview = await factsOf(mint);
    await mint.getByRole("button", { name: "Mint 1 NAND" }).click();
    await resultVerified(
      mint,
      "Minted and verified",
      "Minted, but a check failed",
      "mint confirmation",
      retries,
    );
    const mintHash = sent[1];
    if (mintHash === undefined) throw new Error("the mint was not sent");
    const balance = decodeFunctionResult({
      abi: transistorsAbi,
      functionName: "balanceOf",
      data: hex(
        await fork("eth_call", [
          {
            to: created.args.transistors,
            data: encodeFunctionData({
              abi: transistorsAbi,
              functionName: "balanceOf",
              args: [wallet.address, 0n],
            }),
          },
          "latest",
        ]),
        "balanceOf",
      ),
    });
    expect(balance).toBe(1n);
    evidence.mint = {
      review: mintReview,
      result: await factsOf(mint),
      checks: await checksOf(mint),
      receipt: await minedFacts(mintHash),
      nandHeldAfter: balance,
    };
    await setupContext.close();
    await stop(server);
    server = null;

    // --------------------------------------------------------------- the publish
    builds.push({
      phase: "publish",
      ...build({ NEXT_PUBLIC_PUBLISH_TARGET_CPU: processor }),
    });
    server = await serve();
    const publishContext = await browser.newContext();
    const publishWallet = await walletContext(
      publishContext,
      wallet.address,
      sent,
      log,
    );
    const workshop = await publishContext.newPage();
    await workshop.goto(`${APP_URL}/play/press`);
    await loadSolution(workshop);
    const compiled = workshop.getByRole("region", {
      name: "Compiled for X Layer",
    });
    await expect(forkBanner(compiled)).toBeVisible();
    await expect(
      compiled.locator(`[data-hex="${processor}"]`).first(),
    ).toBeVisible();
    const compiledFacts = await factsOf(compiled);
    await compiled
      .getByRole("button", { name: "Publish this parent circuit" })
      .click();
    const dialog = workshop.getByRole("dialog", {
      name: "Publish this parent circuit",
    });
    await expect(forkBanner(dialog)).toBeVisible();
    await dialog
      .getByRole("button", { name: `Connect ${publishWallet.name}` })
      .click();
    await quoteReady(
      dialog,
      dialog.getByRole("button", { name: "Publish parent circuit" }),
      "tape-out quote",
      retries,
    );
    const publishReview = await factsOf(dialog);
    await dialog
      .getByRole("button", { name: "Publish parent circuit" })
      .click();
    await resultVerified(
      dialog,
      "Published and verified",
      "Published, but a check failed",
      "tape-out confirmation",
      retries,
    );
    await expect(forkBanner(dialog)).toBeVisible();
    await expect(dialog).toContainText(
      "This circuit exists only on the local fork, so it can't run on X Layer.",
    );
    await expect(
      dialog.getByRole("button", { name: "Run on X Layer" }),
    ).toHaveCount(0);
    const publishHash = sent[2];
    if (publishHash === undefined) throw new Error("the tape-out was not sent");
    const publishMined = await minedFacts(publishHash);
    const tapedOut = eventsOf(publishMined, processor, circuitsAbi, "TapedOut")
      .map((entry) =>
        decodeEventLog({
          abi: circuitsAbi,
          eventName: "TapedOut",
          data: entry.data,
          topics: [entry.topics[0] ?? "0x", ...entry.topics.slice(1)],
        }),
      )
      .at(0);
    if (tapedOut?.eventName !== "TapedOut") {
      throw new Error("the tape-out emitted no TapedOut on the fork");
    }
    const readBack = hex(
      await fork("eth_call", [
        {
          to: processor,
          data: encodeFunctionData({
            abi: circuitsAbi,
            functionName: "netlist",
            args: [tapedOut.args.circuitId],
          }),
        },
        numberToHex(BigInt(publishMined.blockNumber)),
      ]),
      "netlist",
    );
    evidence.publish = {
      compiledPanel: compiledFacts,
      forkBannerShown: { entry: true, wizard: true, result: true },
      runOnXLayerOffered: false,
      review: publishReview,
      heading: "Published and verified",
      body: await dialog.locator("h3 + p").first().textContent(),
      result: await factsOf(dialog),
      checks: await checksOf(dialog),
      receipt: publishMined,
      tapedOut: tapedOut.args,
      netlistReadBack: decodeFunctionResult({
        abi: circuitsAbi,
        functionName: "netlist",
        data: readBack,
      }),
    };
    await publishContext.close();
    evidence.outcome = "passed";
  } catch (error) {
    evidence.outcome = "failed";
    evidence.error = (
      error instanceof Error ? error.message : String(error)
    ).replace(TERMINAL_COLOUR, "");
    throw error;
  } finally {
    await stop(server);
    evidence.browser = {
      name: browser.browserType().name(),
      version: browser.version(),
      ...log,
    };
    evidence.sentTransactions = sent;
    evidence.askedAgain = retries;
    if (snapshot !== null) {
      evidence.forkReverted = await fork("evm_revert", [snapshot]);
    }
    evidence.finishedAt = new Date().toISOString();
    writeNewFile(
      resolve(ROOT, rehearsalEvidencePath(startedAt, "fork-ui-rehearsal")),
      `${JSON.stringify(evidence, bigintsAsStrings, 2)}\n`,
    );
  }
  expect(log.xLayerRequests).toEqual([]);
});
