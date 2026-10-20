import { getAddress, keccak256, numberToHex, pad, toHex } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TapeoutChainError } from "./errors";
import { TAPEOUT_BEACONS } from "./pins";
import {
  confirmTapeout,
  quoteTapeout,
  type TapeoutConfirmation,
  type TapeoutQuote,
  type TapeoutTransaction,
  tapeoutTransaction,
} from "./publish";
import type { Address, Bit, Hex, Netlist } from "./types";

/**
 * Publishes for real on a local anvil fork of X Layer, set up like the write-path rehearsal:
 *
 *   UPSTREAM=https://rpc.xlayer.tech PORT=8658 node scripts/chain-spike/rpc-retry-proxy.mjs
 *   anvil --silent --fork-url http://127.0.0.1:8658 --chain-id 196 --port 8657
 *   PUBLISH_FORK_RPC=http://127.0.0.1:8657 pnpm vitest run packages/tapeout/src/publish.fork.test.ts
 *
 * --silent keeps anvil from printing its startup banner, which lists the private keys and mnemonic
 * of its default dev accounts; nothing here uses them, so no log should hold them. anvil then says
 * nothing when it is ready, so wait until `cast chain-id --rpc-url http://127.0.0.1:8657` answers.
 * The variable is not FORK_RPC, which the rehearsal runner sets, so `pnpm test` in a shell that
 * still has FORK_RPC exported does not publish on that fork.
 *
 * The relay forwards only read methods to the public RPC. Every transaction here is sent to the
 * fork, from an impersonated address that exists nowhere else, and the fork is reverted to a
 * snapshot afterwards.
 */
const FORK_RPC = process.env.PUBLISH_FORK_RPC;
const LOCAL_HOSTS: ReadonlySet<string> = new Set([
  "127.0.0.1",
  "localhost",
  "[::1]",
]);
const CPU0: Address = "0x839bdD6fa7A66416A609A735e11DE5411B98574e";
/** TREASURY() of every processor on X Layer (write-path-verification.md, section 1). */
const TREASURY: Address = "0xEBeceDeA36e598b64E17f8d519EB77441C539F76";
/** OpenZeppelin v5 UpgradeableBeacon keeps its implementation in slot 1, after Ownable's owner. */
const BEACON_IMPLEMENTATION_SLOT = numberToHex(1n, { size: 32 });
const ONE_OKB = 10n ** 18n;
const XOR_TABLE: Bit[][] = [[0], [1], [1], [0]];
/** One REF to xor-tapeout-1, TapeOut's own XOR: circuit #1 on CPU #0. */
const XOR_PARENT: Netlist = {
  nIn: 2,
  nOut: 1,
  elements: [{ op: "REF", cpu: CPU0, id: 1n, nIns: 2, nOuts: 1, ins: [2, 3] }],
};
/** An AND made of two NANDs, which burns two NAND transistors on the processor it is taped out on. */
const AND_GATES: Netlist = {
  nIn: 2,
  nOut: 1,
  elements: [
    { op: "NAND", a: 2, b: 3 },
    { op: "NAND", a: 4, b: 4 },
  ],
};
/**
 * anvil loads forked state lazily, one upstream read at a time through the paced relay, so the
 * first quote on a cold fork takes many seconds.
 */
const COLD_FORK_TIMEOUT_MS = 300_000;
/**
 * A quote reads with the publish core's 10 s per attempt, which a cold fork can overrun while it
 * fetches state. What a timed-out attempt fetched stays in anvil's cache, so the next one gets further.
 */
const QUOTE_ATTEMPTS = 4;

/** quoteTapeout through the fork, quoted again while the cold fork is too slow to answer in time. */
async function quoteOnFork(
  url: string,
  netlist: Netlist,
  from: Address,
): Promise<TapeoutQuote> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await quoteTapeout({
        cpu: CPU0,
        netlist,
        from,
        rpcUrls: [url],
        allowLocalFork: true,
      });
    } catch (error) {
      const slowFork =
        error instanceof TapeoutChainError &&
        (error.code === "RPC_TIMEOUT" || error.code === "RPC_UNAVAILABLE");
      if (!slowFork || attempt >= QUOTE_ATTEMPTS) throw error;
    }
  }
}

/** A JSON-RPC request to the fork. Anything but a local node is refused, so no write can reach a public RPC. */
async function forkRpc(
  url: string,
  method: string,
  params: readonly unknown[],
): Promise<unknown> {
  if (!LOCAL_HOSTS.has(new URL(url).hostname)) {
    throw new Error(`PUBLISH_FORK_RPC must be a local anvil node, got ${url}`);
  }
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body: unknown = await response.json();
  if (!isRecord(body) || "error" in body || !("result" in body)) {
    throw new Error(`${method} failed on the fork: ${JSON.stringify(body)}`);
  }
  return body.result;
}

/** Refuses anything but an anvil node forked from chain 196. */
async function assertAnvilForkOfXLayer(url: string): Promise<void> {
  const info = await forkRpc(url, "anvil_nodeInfo", []);
  const environment = isRecord(info) ? info.environment : undefined;
  const forkConfig = isRecord(info) ? info.forkConfig : undefined;
  if (
    !isRecord(environment) ||
    environment.chainId !== 196 ||
    !isRecord(forkConfig) ||
    typeof forkConfig.forkBlockNumber !== "number"
  ) {
    throw new Error(
      `PUBLISH_FORK_RPC is not an anvil fork of X Layer: ${JSON.stringify(info)}`,
    );
  }
}

/** An address derived from a label, so it has no key, no history and no transistors anywhere. */
function syntheticAddress(label: string): Address {
  return getAddress(
    `0x${keccak256(toHex(`gatequest/publish.fork.test/${label}`)).slice(-40)}`,
  );
}

/** syntheticAddress(label), after checking the fork knows nothing about it. */
async function freshAddress(url: string, label: string): Promise<Address> {
  const address = syntheticAddress(label);
  const [balance, nonce, code] = await Promise.all([
    forkRpc(url, "eth_getBalance", [address, "latest"]),
    forkRpc(url, "eth_getTransactionCount", [address, "latest"]),
    forkRpc(url, "eth_getCode", [address, "latest"]),
  ]);
  if (balance !== "0x0" || nonce !== "0x0" || code !== "0x") {
    throw new Error(`${address} (${label}) is not fresh on the fork`);
  }
  return address;
}

/** A fresh address with 1 OKB on the fork, impersonated so the fork accepts its transactions. */
async function fundedAuthor(url: string, label: string): Promise<Address> {
  const author = await freshAddress(url, label);
  await forkRpc(url, "anvil_setBalance", [author, numberToHex(ONE_OKB)]);
  await forkRpc(url, "anvil_impersonateAccount", [author]);
  return author;
}

/** Sends the prepared transaction the way the user's wallet would: from the quoted account. Fork only. */
async function sendAsWallet(
  url: string,
  transaction: TapeoutTransaction,
): Promise<Hex> {
  const txHash = await forkRpc(url, "eth_sendTransaction", [
    {
      from: transaction.from,
      to: transaction.to,
      data: transaction.data,
      value: numberToHex(transaction.value),
      gas: numberToHex(transaction.gas),
    },
  ]);
  if (typeof txHash !== "string" || !/^0x[0-9a-f]{64}$/i.test(txHash)) {
    throw new Error(`eth_sendTransaction returned ${String(txHash)}`);
  }
  return `0x${txHash.slice(2)}`;
}

async function balanceOf(url: string, address: Address): Promise<bigint> {
  const balance = await forkRpc(url, "eth_getBalance", [address, "latest"]);
  if (typeof balance !== "string")
    throw new Error(`eth_getBalance returned ${String(balance)}`);
  return BigInt(balance);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

describe.skipIf(FORK_RPC === undefined)(
  "publishing on an anvil fork of X Layer (PUBLISH_FORK_RPC)",
  () => {
    const url = FORK_RPC ?? "";
    let snapshot: unknown;

    beforeAll(async () => {
      await assertAnvilForkOfXLayer(url);
      snapshot = await forkRpc(url, "evm_snapshot", []);
    }, COLD_FORK_TIMEOUT_MS);

    afterAll(async () => {
      await forkRpc(url, "evm_revert", [snapshot]);
    }, COLD_FORK_TIMEOUT_MS);

    describe("a REF-only parent of xor-tapeout-1 on CPU #0", () => {
      let quote: TapeoutQuote;
      let confirmation: TapeoutConfirmation;
      let paid: bigint;

      beforeAll(async () => {
        const author = await fundedAuthor(url, "ref-parent-author");
        quote = await quoteOnFork(url, XOR_PARENT, author);
        const txHash = await sendAsWallet(url, tapeoutTransaction(quote));
        confirmation = await confirmTapeout({
          txHash,
          quote,
          expectedTruthTable: XOR_TABLE,
          rpcUrls: [url],
          allowLocalFork: true,
        });
        paid = ONE_OKB - (await balanceOf(url, author));
        console.info(
          `[fork] quoted at block ${quote.blockNumber}: id ${quote.predictedCircuitId}, gas limit ${quote.gasLimit}; ${confirmation.status} ${"circuitId" in confirmation ? `#${confirmation.circuitId}` : ""} at block ${"blockNumber" in confirmation ? confirmation.blockNumber : "?"}, gas used ${"gasUsed" in confirmation ? confirmation.gasUsed : "?"}, paid ${paid} wei`,
        );
      }, COLD_FORK_TIMEOUT_MS);

      it("quotes it ready to sign, marked as the fork's, with nothing blocking it", () => {
        // #given / #when the quote above
        // #then
        expect({
          network: quote.network,
          ready: quote.ready,
          blockers: quote.blockers,
          implementation: quote.implementation.ok,
        }).toEqual({
          network: "local-fork",
          ready: true,
          blockers: [],
          implementation: true,
        });
      });

      it("confirms the publish as PUBLISHED_VERIFIED, every check passed", () => {
        // #given / #when the tape-out sent from the quote and confirmed above
        // #then
        expect({
          status: confirmation.status,
          outcomes:
            "checks" in confirmation
              ? confirmation.checks.map(({ id, outcome }) => [id, outcome])
              : [],
        }).toEqual({
          status: "PUBLISHED_VERIFIED",
          outcomes: [
            ["transaction", "pass"],
            ["implementation", "pass"],
            ["events", "pass"],
            ["netlist", "pass"],
            ["circuitInfo", "pass"],
            ["evaluation", "pass"],
          ],
        });
      });

      it("mints the circuit id the dry run predicted", () => {
        // #given / #when
        const circuitId =
          "circuitId" in confirmation ? confirmation.circuitId : undefined;
        // #then
        expect(circuitId).toBe(quote.predictedCircuitId);
      });

      it("takes from the wallet exactly what the confirmation reports: TAPEOUT_FEE plus gas", () => {
        // #given / #when
        const reported =
          "gasUsed" in confirmation && quote.fee !== null
            ? {
                feePaidWei: confirmation.feePaidWei,
                feePlusGas:
                  quote.fee +
                  confirmation.gasUsed * confirmation.effectiveGasPrice,
              }
            : undefined;
        // #then
        expect(reported).toEqual({ feePaidWei: paid, feePlusGas: paid });
      });
    });

    describe("a NAND netlist from an address that holds no transistors", () => {
      it(
        "is not ready, and names the NAND transistors it is missing",
        async () => {
          // #given
          const from = await freshAddress(url, "no-transistors");
          // #when
          const quote = await quoteOnFork(url, AND_GATES, from);
          // #then
          expect({
            ready: quote.ready,
            blockers: quote.blockers,
            dryRun: quote.dryRunError?.code,
          }).toEqual({
            ready: false,
            blockers: [
              "Taping out this netlist burns 2 NAND transistors from your wallet on processor 0x839b…574e, but the wallet holds 0. Mint 2 more there first, or build those gates from published circuits through REF, which burn none.",
            ],
            dryRun: "INSUFFICIENT_TRANSISTORS",
          });
        },
        COLD_FORK_TIMEOUT_MS,
      );
    });

    describe("a tape-out sent after the circuits beacon moved to logic that pays someone else", () => {
      let confirmation: TapeoutConfirmation;
      let treasuryGain: bigint;
      let redirectedGain: bigint;

      beforeAll(async () => {
        const author = await fundedAuthor(url, "swapped-beacon-author");
        const redirected = syntheticAddress("swapped-beacon-payee");
        const quote = await quoteOnFork(url, XOR_PARENT, author);
        const transaction = tapeoutTransaction(quote);
        // The pinned code with its TREASURY constant swapped, behind a beacon that now names it.
        const pinned = await forkRpc(url, "eth_getCode", [
          quote.implementation.actual.circuitsImplementation,
          "latest",
        ]);
        const swapped = String(pinned).replaceAll(
          TREASURY.slice(2).toLowerCase(),
          redirected.slice(2).toLowerCase(),
        );
        const logic = syntheticAddress("swapped-beacon-logic");
        await forkRpc(url, "anvil_setCode", [logic, swapped]);
        await forkRpc(url, "anvil_setStorageAt", [
          TAPEOUT_BEACONS.circuits,
          BEACON_IMPLEMENTATION_SLOT,
          pad(logic),
        ]);
        const before = await Promise.all([
          balanceOf(url, TREASURY),
          balanceOf(url, redirected),
        ]);
        const txHash = await sendAsWallet(url, transaction);
        confirmation = await confirmTapeout({
          txHash,
          quote,
          expectedTruthTable: XOR_TABLE,
          rpcUrls: [url],
          allowLocalFork: true,
        });
        treasuryGain = (await balanceOf(url, TREASURY)) - before[0];
        redirectedGain = (await balanceOf(url, redirected)) - before[1];
        console.info(
          `[fork] swapped beacon: ${confirmation.status}; TREASURY +${treasuryGain} wei, redirected payee +${redirectedGain} wei`,
        );
      }, COLD_FORK_TIMEOUT_MS);

      it("ran under the swapped logic, which paid the fee elsewhere", () => {
        // #given / #when the tape-out above
        // #then
        expect({ treasuryGain, paidElsewhere: redirectedGain > 0n }).toEqual({
          treasuryGain: 0n,
          paidElsewhere: true,
        });
      });

      it("is reported unverified, with only the implementation check failing", () => {
        // #given / #when the tape-out above
        // #then
        expect({
          status: confirmation.status,
          failed:
            "checks" in confirmation
              ? confirmation.checks
                  .filter((check) => check.outcome === "fail")
                  .map((check) => check.id)
              : [],
        }).toEqual({
          status: "PUBLISHED_UNVERIFIED",
          failed: ["implementation"],
        });
      });
    });
  },
);
