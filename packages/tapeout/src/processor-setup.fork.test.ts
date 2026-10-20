import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  assertAnvilForkOfXLayer,
  balanceOf,
  COLD_FORK_TIMEOUT_MS,
  forkRpc,
  fundedAccount,
  ONE_OKB,
  onSlowFork,
  sendAsWallet,
} from "./anvil-fork";
import {
  type CreateProcessorQuote,
  confirmCreateProcessor,
  confirmMint,
  createProcessorTransaction,
  type MintConfirmation,
  type MintQuote,
  mintTransactionFrom,
  type ProcessorConfirmation,
  quoteCreateProcessor,
  quoteMintTransistors,
} from "./processor-setup";
import {
  confirmTapeout,
  quoteTapeout,
  type TapeoutConfirmation,
  type TapeoutQuote,
  tapeoutTransaction,
} from "./publish";
import type { Address, Bit, Netlist } from "./types";

/**
 * Sets up GateQuest's processor for real on a local anvil fork of X Layer, behind the read-only
 * relay, the way publish.fork.test.ts publishes:
 *
 *   UPSTREAM=https://rpc.xlayer.tech PORT=8708 node scripts/chain-spike/rpc-retry-proxy.mjs
 *   anvil --silent --fork-url http://127.0.0.1:8708 --chain-id 196 --port 8707 --no-rate-limit
 *   PUBLISH_FORK_RPC=http://127.0.0.1:8707 pnpm vitest run packages/tapeout/src/processor-setup.fork.test.ts
 *
 * One synthetic creator, impersonated on the fork, creates the processor with createCPU, tapes out a
 * REF-only parent of TapeOut's XOR on it, and mints one NAND transistor there, each step quoted,
 * sent as the wallet would send it, and confirmed. The fork is reverted to a snapshot afterwards.
 * Nothing here exists on mainnet. Run one fork test file at a time against a node, or pass
 * --no-file-parallelism: a file reverting its snapshot undoes the other file's transactions.
 */
const FORK_RPC = process.env.PUBLISH_FORK_RPC;
const SCOPE = "processor-setup.fork.test";
const CPU0: Address = "0x839bdD6fa7A66416A609A735e11DE5411B98574e";
/** createCPU arguments of the GateQuest processor (decision of 2026-10-19). */
const TERMS = {
  name: "GateQuest",
  symbol: "GQ",
  story:
    "Circuits that GateQuest learners publish by wiring together other people's published TapeOut circuits.",
  supplyCap: 10_000n,
  mintPrice: 0n,
} as const;
const XOR_TABLE: Bit[][] = [[0], [1], [1], [0]];
/** One REF to xor-tapeout-1, TapeOut's own XOR: circuit #1 on CPU #0. */
const XOR_PARENT: Netlist = {
  nIn: 2,
  nOut: 1,
  elements: [{ op: "REF", cpu: CPU0, id: 1n, nIns: 2, nOuts: 1, ins: [2, 3] }],
};

describe.skipIf(FORK_RPC === undefined)(
  "setting up GateQuest's processor on an anvil fork of X Layer (PUBLISH_FORK_RPC)",
  () => {
    const url = FORK_RPC ?? "";
    const fork = { rpcUrls: [url], allowLocalFork: true } as const;
    let snapshot: unknown;
    let creator: Address;
    let createQuote: CreateProcessorQuote;
    let created: ProcessorConfirmation;
    let paidForProcessor: bigint;
    let parentQuote: TapeoutQuote;
    let parent: TapeoutConfirmation;
    let mintQuote: MintQuote;
    let minted: MintConfirmation;
    let paidForMint: bigint;

    beforeAll(async () => {
      await assertAnvilForkOfXLayer(url);
      snapshot = await forkRpc(url, "evm_snapshot", []);
      creator = await fundedAccount(url, SCOPE, "creator");

      createQuote = await onSlowFork(() =>
        quoteCreateProcessor({ ...TERMS, from: creator, ...fork }),
      );
      const createHash = await sendAsWallet(
        url,
        createProcessorTransaction(createQuote),
      );
      created = await confirmCreateProcessor({
        txHash: createHash,
        quote: createQuote,
        ...fork,
      });
      paidForProcessor = ONE_OKB - (await balanceOf(url, creator));
      if (created.status === "PENDING" || created.circuits === null) {
        throw new Error(
          `createCPU did not create a processor: ${created.reason}`,
        );
      }
      const { circuits, transistors } = created;

      parentQuote = await onSlowFork(() =>
        quoteTapeout({
          cpu: circuits,
          netlist: XOR_PARENT,
          from: creator,
          ...fork,
        }),
      );
      parent = await confirmTapeout({
        txHash: await sendAsWallet(url, tapeoutTransaction(parentQuote)),
        quote: parentQuote,
        expectedTruthTable: XOR_TABLE,
        ...fork,
      });

      const beforeMint = await balanceOf(url, creator);
      mintQuote = await onSlowFork(() =>
        quoteMintTransistors({
          transistors,
          id: 0,
          amount: 1n,
          from: creator,
          ...fork,
        }),
      );
      minted = await confirmMint({
        txHash: await sendAsWallet(url, mintTransactionFrom(mintQuote)),
        quote: mintQuote,
        ...fork,
      });
      paidForMint = beforeMint - (await balanceOf(url, creator));
      console.info(
        `[fork] createCPU quoted at block ${createQuote.blockNumber}: deployFee ${createQuote.deployFee}, gas limit ${createQuote.gasLimit}; ${created.status} at block ${created.blockNumber}, gas used ${created.gasUsed}, processor ${created.circuits}, transistors ${created.transistors}, paid ${paidForProcessor} wei`,
      );
      console.info(
        `[fork] REF-only parent on the new processor: ${parent.status} ${"circuitId" in parent ? `#${parent.circuitId}` : ""}, gas used ${"gasUsed" in parent ? parent.gasUsed : "?"}`,
      );
      console.info(
        `[fork] mint 1 NAND: value ${mintQuote.value}, ${minted.status}, gas used ${"gasUsed" in minted ? minted.gasUsed : "?"}, paid ${paidForMint} wei`,
      );
    }, COLD_FORK_TIMEOUT_MS);

    afterAll(async () => {
      if (snapshot !== undefined) await forkRpc(url, "evm_revert", [snapshot]);
    }, COLD_FORK_TIMEOUT_MS);

    it("quotes createCPU ready to sign, marked as the fork's, with the live deployFee and no blockers", () => {
      // #given / #when the quote above
      // #then
      expect({
        network: createQuote.network,
        ready: createQuote.ready,
        blockers: createQuote.blockers,
        implementation: createQuote.implementation.ok,
        deployFee: createQuote.deployFee,
        predicted: createQuote.predicted !== null,
      }).toEqual({
        network: "local-fork",
        ready: true,
        blockers: [],
        implementation: true,
        deployFee: 6_600_000_000_000_000n,
        predicted: true,
      });
    });

    it("confirms the new processor as PROCESSOR_VERIFIED, every check passed", () => {
      // #given / #when the processor created and confirmed above
      // #then
      expect({
        status: created.status,
        outcomes:
          "checks" in created
            ? created.checks.map(({ id, outcome }) => [id, outcome])
            : [],
      }).toEqual({
        status: "PROCESSOR_VERIFIED",
        outcomes: [
          ["transaction", "pass"],
          ["implementation", "pass"],
          ["event", "pass"],
          ["registration", "pass"],
          ["code", "pass"],
          ["terms", "pass"],
        ],
      });
    });

    it("creates the processor at the addresses the dry run predicted, with the wallet as creator", () => {
      // #given / #when
      const addresses =
        created.status === "PENDING" || created.circuits === null
          ? null
          : {
              circuits: created.circuits,
              transistors: created.transistors,
              creator: created.creator,
            };
      // #then
      expect(addresses).toEqual({ ...createQuote.predicted, creator });
    });

    it("takes exactly deployFee plus gas from the wallet, as the confirmation reports, and credits nothing back", () => {
      // #given / #when
      const reported =
        created.status === "PENDING" || createQuote.deployFee === null
          ? undefined
          : {
              feePaidWei: created.feePaidWei,
              feePlusGas:
                createQuote.deployFee +
                created.gasUsed * created.effectiveGasPrice,
              credited: "creditedWei" in created ? created.creditedWei : null,
            };
      // #then
      expect(reported).toEqual({
        feePaidWei: paidForProcessor,
        feePlusGas: paidForProcessor,
        credited: 0n,
      });
    });

    it("publishes a REF-only parent on the new processor as PUBLISHED_VERIFIED, its circuit #1", () => {
      // #given / #when the parent quoted, sent and confirmed above
      // #then
      expect({
        ready: parentQuote.ready,
        status: parent.status,
        circuitId: "circuitId" in parent ? parent.circuitId : undefined,
      }).toEqual({ ready: true, status: "PUBLISHED_VERIFIED", circuitId: 1n });
    });

    it("mints one NAND transistor there for exactly the protocol fee, as MINT_VERIFIED", () => {
      // #given / #when the mint quoted, sent and confirmed above
      // #then
      expect({
        ready: mintQuote.ready,
        value: mintQuote.value,
        protocolFee: mintQuote.protocolFee,
        status: minted.status,
        balance: "balance" in minted ? minted.balance : undefined,
        outcomes:
          "checks" in minted
            ? minted.checks.map(({ id, outcome }) => [id, outcome])
            : [],
      }).toEqual({
        ready: true,
        value: mintQuote.protocolFee,
        protocolFee: 660_000_000_000_000n,
        status: "MINT_VERIFIED",
        balance: 1n,
        outcomes: [
          ["transaction", "pass"],
          ["implementation", "pass"],
          ["events", "pass"],
          ["balance", "pass"],
        ],
      });
    });

    it("takes exactly the mint's value plus gas from the wallet, as the confirmation reports", () => {
      // #given / #when
      const reported =
        minted.status === "PENDING" || mintQuote.value === null
          ? undefined
          : {
              feePaidWei: minted.feePaidWei,
              valuePlusGas:
                mintQuote.value + minted.gasUsed * minted.effectiveGasPrice,
            };
      // #then
      expect(reported).toEqual({
        feePaidWei: paidForMint,
        valuePlusGas: paidForMint,
      });
    });
  },
);
