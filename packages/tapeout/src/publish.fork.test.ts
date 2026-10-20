import { numberToHex, pad } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  assertAnvilForkOfXLayer,
  balanceOf,
  COLD_FORK_TIMEOUT_MS,
  forkRpc,
  freshAddress,
  fundedAccount,
  ONE_OKB,
  onSlowFork,
  sendAsWallet,
  syntheticAddress,
} from "./anvil-fork";
import { TAPEOUT_BEACONS } from "./pins";
import {
  confirmTapeout,
  quoteTapeout,
  type TapeoutConfirmation,
  type TapeoutQuote,
  tapeoutTransaction,
} from "./publish";
import type { Address, Bit, Netlist } from "./types";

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
 * snapshot afterwards. Run one fork test file at a time against a node, or pass
 * --no-file-parallelism: a file reverting its snapshot undoes the other file's transactions.
 */
const FORK_RPC = process.env.PUBLISH_FORK_RPC;
const SCOPE = "publish.fork.test";
const CPU0: Address = "0x839bdD6fa7A66416A609A735e11DE5411B98574e";
/** TREASURY() of every processor on X Layer (write-path-verification.md, section 1). */
const TREASURY: Address = "0xEBeceDeA36e598b64E17f8d519EB77441C539F76";
/** OpenZeppelin v5 UpgradeableBeacon keeps its implementation in slot 1, after Ownable's owner. */
const BEACON_IMPLEMENTATION_SLOT = numberToHex(1n, { size: 32 });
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

/** quoteTapeout on CPU #0 through the fork, quoted again while the cold fork is too slow to answer in time. */
function quoteOnFork(
  url: string,
  netlist: Netlist,
  from: Address,
): Promise<TapeoutQuote> {
  return onSlowFork(() =>
    quoteTapeout({
      cpu: CPU0,
      netlist,
      from,
      rpcUrls: [url],
      allowLocalFork: true,
    }),
  );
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
        const author = await fundedAccount(url, SCOPE, "ref-parent-author");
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
          const from = await freshAddress(url, SCOPE, "no-transistors");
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
        const author = await fundedAccount(url, SCOPE, "swapped-beacon-author");
        const redirected = syntheticAddress(SCOPE, "swapped-beacon-payee");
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
        const logic = syntheticAddress(SCOPE, "swapped-beacon-logic");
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
