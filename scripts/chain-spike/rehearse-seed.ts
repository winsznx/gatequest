/**
 * Rehearses GateQuest's two seed compositions end to end on a local anvil fork of X Layer mainnet
 * and writes what happened to a new file, evidence/chain/fork-rehearsal-<UTC start, to the
 * second>.json. It never replaces an earlier run's file, a failed run's included. It is fork
 * evidence: no transaction, circuit id or processor it describes exists on mainnet.
 *
 *   A. press interlock: the press mission's solution, a three-input AND from two REFs to and-gatesmith-1
 *   B. two-author half adder: REF(xor-tapeout-1) gives the sum, REF(and-gatesmith-1) the carry
 *
 * Each Circuit graph is compiled with @gatequest/logic and checked with verifyCompiled against the
 * curated pinned netlists before anything is quoted. Then the publish core of @gatequest/tapeout
 * quotes it, this script sends the quoted transaction the way a wallet would, and confirmTapeout
 * reads the circuit back. That runs on CPU #0 and again on a GateQuest processor that
 * factory.createCPU makes on the fork for exactly the deployFee it reads there.
 *
 *   UPSTREAM=https://rpc.xlayer.tech PORT=8668 node scripts/chain-spike/rpc-retry-proxy.mjs &
 *   anvil --silent --fork-url http://127.0.0.1:8668 --chain-id 196 --port 8667 --auto-impersonate --no-rate-limit &
 *   FORK_RPC=http://127.0.0.1:8667 pnpm exec vitest run --config scripts/chain-spike/vitest.rehearse.config.ts
 *
 * Start anvil with --silent: its startup banner lists the private keys and mnemonic of its default
 * dev accounts, and a log of it would store them. The rehearsal never uses those accounts. A silent
 * anvil does not say when it is ready, so the script waits until anvil_nodeInfo answers.
 *
 * Every state change goes to FORK_RPC, which must answer anvil_nodeInfo as a local fork of chain 196,
 * and comes from synthetic addresses nobody holds a key for, which anvil impersonates. Those are
 * funded only once both are found unused, and nothing is written to the fork when they are not.
 * The fork is snapshotted first and reverted at the end. UPSTREAM_RPC (default
 * https://rpc.xlayer.tech) only receives LIVE_READ_METHODS and `cast gas-price`. REHEARSAL_OUT
 * overrides the evidence path; that file must not exist yet either.
 * Type-check with `pnpm exec tsc -p scripts/chain-spike/tsconfig.json`.
 */
import { execFileSync } from "node:child_process";
import { isAbsolute, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  type CustomTransport,
  createPublicClient,
  custom,
  decodeFunctionResult,
  encodeFunctionData,
  formatEther,
  formatGwei,
  type HttpTransport,
  http,
  keccak256,
  numberToHex,
  type PublicClient,
  parseAbi,
  parseEventLogs,
} from "viem";
import { describe, expect, it } from "vitest";
import {
  type CuratedModule,
  getModule,
  MISSIONS,
  resolveCuratedCircuit,
  toModuleBinding,
} from "../../packages/content/src/index";
import {
  type Circuit,
  type CompileResult,
  compile,
  type Signal,
  truthTable as semanticTruthTable,
  verifyCompiled,
  type Wire,
} from "../../packages/logic/src/index";
import {
  type Address,
  type Bit,
  type CircuitInfo,
  type ConfirmTapeoutOptions,
  circuitStats,
  circuitsAbi,
  confirmTapeout,
  type Element,
  factoryAbi,
  type Hex,
  indexToBits,
  truthTable as netlistTruthTable,
  type PublishedTapeout,
  packBits,
  quoteTapeout,
  TapeoutChainError,
  type TapeoutConfirmation,
  type TapeoutQuote,
  type TapeoutTransaction,
  tapeoutTransaction,
  transistorsAbi,
  unpackBits,
  X_LAYER,
} from "../../packages/tapeout/src/index";
import { rehearsalEvidencePath, writeNewFile } from "./evidence-file";
import {
  type AccountFork,
  type FreshAccount,
  prepareFreshAccounts,
} from "./rehearsal-accounts";

const NETWORK = "anvil fork of X Layer mainnet, NOT mainnet";
const SCRIPT = "scripts/chain-spike/rehearse-seed.ts";
const FORK_RPC = process.env.FORK_RPC;
const UPSTREAM_RPC = process.env.UPSTREAM_RPC ?? "https://rpc.xlayer.tech";
const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const LOCAL_HOSTS: ReadonlySet<string> = new Set([
  "127.0.0.1",
  "localhost",
  "[::1]",
]);
/** All this script sends to UPSTREAM_RPC, besides eth_gasPrice through `cast gas-price`. */
const LIVE_READ_METHODS: ReadonlySet<string> = new Set([
  "eth_chainId",
  "eth_blockNumber",
  "eth_getBlockByNumber",
  "eth_call",
]);

/** anvil fetches forked state lazily, one upstream read at a time through the paced relay. */
const REHEARSAL_TIMEOUT_MS = 1_800_000;
const RPC_TIMEOUT_MS = 300_000;
/** How long a silent anvil gets to start listening; it fetches the fork block first. */
const NODE_START_TIMEOUT_MS = 120_000;
const NODE_POLL_MS = 500;
/**
 * The publish core gives each request 10 s. On a cold fork a quote can need longer, while anvil
 * fetches the accounts and slots it touches; whatever a timed-out attempt fetched stays cached in
 * anvil, so the next attempt gets further.
 */
const TRANSPORT_ATTEMPTS = 4;
const TRANSPORT_RETRY_DELAY_MS = 5_000;
/** confirmTapeout re-runs every check when called again, so an UNVERIFIED caused by a slow read can still become VERIFIED. */
const CONFIRM_ATTEMPTS = 3;

/** X Layer CPU #0, "OnlyTestXLayer". Its transistors are sold out, but a REF-only parent burns none. */
const CPU0: Address = "0x839bdD6fa7A66416A609A735e11DE5411B98574e";
/** OP Stack GasPriceOracle predeploy, version 1.6.0 with isIsthmus() true on X Layer (read 2026-10-19). */
const GAS_PRICE_ORACLE: Address = "0x420000000000000000000000000000000000000F";
const ONE_OKB = 10n ** 18n;

/** createCPU arguments for a dedicated GateQuest processor. */
const GATEQUEST_PROCESSOR = {
  name: "GateQuest",
  symbol: "GQ",
  story:
    "Circuits that GateQuest learners publish by wiring together other people's published TapeOut circuits.",
  transistorSupply: 10_000n,
  mintPrice: 0n,
} as const;

/**
 * Entries the package ABIs leave out. createCPU, CPUCreated and story() are copied from
 * abi/factory.json and abi/transistors.json, whose selectors were matched to the live dispatchers;
 * balanceOf(address) is the circuits contract's ERC-721 balance.
 */
const rehearsalAbi = parseAbi([
  "function createCPU(string name, string symbol, string story, uint256 transistorSupply, uint256 mintPrice) payable returns (address transistorsAddr, address circuitsAddr)",
  "event CPUCreated(address indexed circuits, address indexed transistors, address indexed creator, string name, uint256 supply, uint256 mintPrice)",
  "function story() view returns (string)",
  "function balanceOf(address owner) view returns (uint256)",
]);

const gasPriceOracleAbi = parseAbi([
  "function baseFeeScalar() view returns (uint32)",
  "function blobBaseFeeScalar() view returns (uint32)",
  "function getOperatorFee(uint256 gasUsed) view returns (uint256)",
]);

interface CompositionSpec {
  key: string;
  title: string;
  /** Where the Circuit graph comes from. */
  graph: string;
  circuit: () => Circuit;
  nIn: number;
  nOut: number;
  /** The REF records compile() must emit, in order: the curated module each points at and its input signals. */
  refs: readonly { module: string; ins: readonly number[] }[];
  /** Row i holds the outputs for the inputs whose LSB-first packing is i. */
  expected: readonly (readonly Bit[])[];
}

const COMPOSITIONS: readonly CompositionSpec[] = [
  {
    key: "press-interlock",
    title:
      "Press interlock: a three-input AND made of two REFs to one published AND",
    graph: "the press mission's solution, MISSIONS in @gatequest/content",
    circuit: pressSolution,
    nIn: 3,
    nOut: 1,
    refs: [
      { module: "and-gatesmith-1", ins: [2, 3] },
      { module: "and-gatesmith-1", ins: [5, 4] },
    ],
    expected: [[0], [0], [0], [0], [0], [0], [0], [1]],
  },
  {
    key: "two-author-half-adder",
    title:
      "Two-author half adder: TapeOut's XOR gives the sum, GateSmith's AND the carry",
    graph:
      "built in this script from toModuleBinding(xor-tapeout-1) and toModuleBinding(and-gatesmith-1)",
    circuit: halfAdderCircuit,
    nIn: 2,
    nOut: 2,
    refs: [
      { module: "xor-tapeout-1", ins: [2, 3] },
      { module: "and-gatesmith-1", ins: [2, 3] },
    ],
    expected: [
      [0, 0],
      [1, 0],
      [1, 0],
      [0, 1],
    ],
  },
];

type CompiledDraft = Extract<CompileResult, { ok: true }>;

interface CheckResult {
  id: string;
  title: string;
  pass: boolean;
  /** What was compared and what came back, or why the check failed. */
  detail: string;
  ms: number;
}

interface Checked<T> {
  value: T;
  detail: string;
}

interface Fork {
  url: string;
  client: PublicClient<HttpTransport>;
  request(method: string, params: readonly unknown[]): Promise<unknown>;
  record: ForkRecord;
}

interface ForkRecord {
  rpc: string;
  client: string;
  chainId: number;
  hardFork: string | null;
  /** What anvil forked from: the local read-only relay in front of the upstream RPC. */
  forkUrl: string;
  forkBlockNumber: bigint;
  forkBlockHash: Hex | null;
  upstreamRpc: string;
  /** The upstream's hash for the fork block; equal to forkBlockHash when the fork is of that chain. */
  upstreamBlockHash: Hex | null;
  gasPriceAtStartWei: bigint | null;
}

interface LiveRequest {
  method: string;
  params: readonly unknown[];
  at: string;
  result?: unknown;
  error?: string;
}

interface Upstream {
  url: string;
  client: PublicClient<CustomTransport>;
  /** Every request sent to mainnet, in order, with its answer. */
  requests: LiveRequest[];
}

interface LiveRecord {
  rpc: string;
  readOnly: string;
  gasPrice: {
    wei: bigint;
    gwei: string;
    command: string;
    readAt: string;
    headBlock: bigint;
  } | null;
  fees: {
    block: bigint;
    tapeoutFeeCpu0Wei: bigint;
    deployFeeWei: bigint;
  } | null;
  /** OP Stack L1 data fee scalars; both 0 means no transaction pays an L1 data fee. */
  l1DataFee: { baseFeeScalar: number; blobBaseFeeScalar: number } | null;
  /** Isthmus operator fee, GasPriceOracle.getOperatorFee(gasUsed), for each gasUsed measured here. */
  operatorFees: { gasUsed: bigint; feeWei: bigint }[];
  requests: LiveRequest[];
}

type AccountRecord = FreshAccount<"author" | "operator">;

interface BuiltComposition {
  spec: CompositionSpec;
  circuit: Circuit;
  compiled: CompiledDraft;
  /** The circuitInfo the new circuit should report, from the curated pinned netlists. */
  info: CircuitInfo;
}

interface CompositionRecord {
  key: string;
  title: string;
  graph: string;
  circuit: Circuit;
  modules: ModuleProvenance[];
  expected: readonly (readonly Bit[])[];
  compiled: CompiledDraft | null;
  verifyCompiled: ReturnType<typeof verifyCompiled> | null;
  semanticTable: Signal[][] | null;
  netlistTable: Bit[][] | null;
  localInfo: CircuitInfo | null;
}

/** What the curated registry pinned about a module the composition REFs. */
type ModuleProvenance = Pick<
  CuratedModule,
  | "key"
  | "cpu"
  | "cpuIndex"
  | "cpuName"
  | "circuitId"
  | "author"
  | "gateCount"
  | "truthTable"
  | "netlist"
  | "pinnedAtBlock"
>;

interface Target {
  id: string;
  label: string;
  cpu: Address;
}

interface Before {
  nextId: bigint;
  /** ERC-721 balance of the author on this processor: 0 means this tape-out is its first circuit here. */
  authorCircuitsOnProcessor: bigint;
  authorBalanceWei: bigint;
}

interface EvalRow {
  row: number;
  inputs: Bit[];
  expected: Bit[];
  /** From confirmTapeout: eval through Multicall3, bundled with the block number. */
  viaPublishCore: {
    packedInput: Hex;
    packedOutput: Hex;
    outputs: Bit[];
    blockNumber: bigint;
  } | null;
  /** A direct eth_call of eval(id, packedInput) on the processor, outside the publish core. */
  direct: { packedInput: Hex; returned: Hex; outputs: Bit[] };
  match: boolean;
}

interface TapeoutRecord {
  composition: string;
  processor: string;
  cpu: Address;
  author: Address;
  before: Before | null;
  quoteRetries: string[];
  quote: TapeoutQuote | null;
  transaction: TapeoutTransaction | null;
  forkTxHash: Hex | null;
  confirmRetries: string[];
  /** Every confirmTapeout result, in order; the last one counts. */
  confirmations: TapeoutConfirmation[];
  after: { authorBalanceWei: bigint; nand: bigint; latch: bigint } | null;
  evalRows: EvalRow[];
}

interface ProcessorCreation {
  args: typeof GATEQUEST_PROCESSOR;
  creator: Address | null;
  deployFeeWei: bigint | null;
  cpuCountBefore: bigint | null;
  dryRun: { transistors: Address; circuits: Address } | null;
  gasEstimate: bigint | null;
  forkTxHash: Hex | null;
  receipt: {
    status: string;
    blockNumber: bigint;
    gasUsed: bigint;
    effectiveGasPrice: bigint;
  } | null;
  event: {
    circuits: Address;
    transistors: Address;
    creator: Address;
    name: string;
    supply: bigint;
    mintPrice: bigint;
  } | null;
  operatorPaidWei: bigint | null;
  registration: {
    isCPU: boolean;
    cpuCountAfter: bigint;
    cpuIndex: bigint;
  } | null;
  /** name() and symbol() of the circuits contract; story, supply, price and creator of the transistors contract. */
  terms: {
    name: string;
    symbol: string;
    story: string;
    supplyCap: bigint;
    mintPrice: bigint;
    creator: Address;
  } | null;
  code: {
    circuitsProxyCodeHash: Hex;
    transistorsProxyCodeHash: Hex;
    cpu0CircuitsProxyCodeHash: Hex;
    cpu0TransistorsProxyCodeHash: Hex;
  } | null;
}

interface CostRecord {
  action: string;
  composition: string | null;
  processor: string;
  /** The value the transaction carried: TAPEOUT_FEE, or deployFee for createCPU. */
  valueWei: bigint;
  gasUsed: bigint;
  gasLimit: bigint | null;
  /** True when the sender held no circuit on the processor before, so its ERC-721 balance slot went from 0 to 1. */
  firstCircuitOfSender: boolean | null;
  /** True when the processor had no circuit before (nextId 0), so its nextId slot went from 0 to 1 too. */
  firstCircuitOnProcessor: boolean | null;
  atForkGasPrice: { gasPriceWei: bigint; totalWei: bigint; totalOkb: string };
  atLiveGasPrice: {
    gasPriceWei: bigint;
    l1DataFeeWei: bigint | null;
    operatorFeeWei: bigint | null;
    totalWei: bigint;
    totalOkb: string;
    /** value + gasLimit × live gas price: the most the quoted transaction could cost on mainnet. */
    maxAtGasLimitOkb: string | null;
  } | null;
}

type MeasuredCost = Omit<CostRecord, "atForkGasPrice" | "atLiveGasPrice"> & {
  forkGasPrice: bigint;
};

interface Report {
  format: "gatequest-fork-rehearsal/1";
  network: typeof NETWORK;
  subject: string;
  statement: string;
  script: string;
  command: string;
  startedAt: string;
  completedAt: string;
  outcome: "ok" | "failed";
  problems: string[];
  fork: ForkRecord;
  liveMainnet: LiveRecord;
  accounts: AccountRecord[];
  compositions: CompositionRecord[];
  gatequestProcessor: ProcessorCreation;
  tapeouts: TapeoutRecord[];
  costs: CostRecord[];
  checks: CheckResult[];
  snapshot: { id: string; revertedAtEnd: boolean };
}

interface Context {
  fork: Fork;
  upstream: Upstream;
  checks: CheckResult[];
}

describe("seed compositions on an anvil fork of X Layer mainnet", () => {
  it(
    "publishes both on CPU #0 and on a new GateQuest processor, and every rehearsal check passes",
    async () => {
      // #given
      if (FORK_RPC === undefined) {
        throw new Error(
          "Set FORK_RPC to a local anvil fork of X Layer (see the header of rehearse-seed.ts).",
        );
      }
      // #when
      const report = await rehearse(FORK_RPC);
      // #then
      expect(report.problems).toEqual([]);
    },
    REHEARSAL_TIMEOUT_MS,
  );
});

async function rehearse(forkUrl: string): Promise<Report> {
  const startedAt = new Date().toISOString();
  const fork = await connectFork(forkUrl);
  const upstream = createUpstream(UPSTREAM_RPC);
  const context: Context = { fork, upstream, checks: [] };
  const live: LiveRecord = {
    rpc: upstream.url,
    readOnly:
      "X Layer mainnet received only the read-only requests listed here, plus eth_gasPrice through `cast gas-price`. anvil read mainnet state through scripts/chain-spike/rpc-retry-proxy.mjs, which forwards read methods only. Nothing was signed or broadcast to mainnet.",
    gasPrice: null,
    fees: null,
    l1DataFee: null,
    operatorFees: [],
    requests: upstream.requests,
  };
  const snapshotId = await fork.request("evm_snapshot", []);
  if (typeof snapshotId !== "string") {
    throw new Error(`evm_snapshot returned ${JSON.stringify(snapshotId)}`);
  }

  const accounts: AccountRecord[] = [];
  const compositions: CompositionRecord[] = [];
  const tapeouts: TapeoutRecord[] = [];
  let creation: ProcessorCreation | undefined;
  let costs: CostRecord[] = [];
  let reverted = false;
  try {
    await checkEnvironment(context, live, accounts);
    const author = accounts.find((account) => account.role === "author");
    const operator = accounts.find((account) => account.role === "operator");

    const built: BuiltComposition[] = [];
    for (const spec of COMPOSITIONS) {
      const { record, composition } = await buildComposition(context, spec);
      compositions.push(record);
      if (composition !== undefined) built.push(composition);
    }

    const cpu0: Target = { id: "cpu0", label: "CPU #0", cpu: CPU0 };
    for (const composition of built) {
      if (author === undefined) {
        tapeoutNotRun(context, cpu0, composition, "no author account");
      } else {
        tapeouts.push(
          await rehearseTapeout(context, cpu0, composition, author.address),
        );
      }
    }

    const created = await createGateQuestProcessor(context, operator?.address);
    creation = created.record;
    const gatequest: Target = {
      id: "gatequest",
      label: "GateQuest processor (created on the fork)",
      cpu: created.cpu ?? CPU0,
    };
    for (const composition of built) {
      if (created.cpu === undefined || author === undefined) {
        tapeoutNotRun(
          context,
          gatequest,
          composition,
          author === undefined
            ? "no author account"
            : "the GateQuest processor was not created",
        );
      } else {
        tapeouts.push(
          await rehearseTapeout(
            context,
            gatequest,
            composition,
            author.address,
          ),
        );
      }
    }

    if (tapeouts.some((tapeout) => tapeout.quote !== null)) {
      await checkLiveFees(context, live, tapeouts, creation);
    } else {
      notRun(
        context.checks,
        "live-fees",
        "mainnet charges what the fork did",
        "no tape-out was quoted to compare",
      );
    }
    costs = costsOf(tapeouts, creation, live);
  } finally {
    reverted = (await fork.request("evm_revert", [snapshotId])) === true;
  }

  const problems = context.checks
    .filter((check) => !check.pass)
    .map((check) => `${check.id}: ${check.detail}`);
  if (!reverted) problems.push("snapshot: evm_revert did not return true");
  const report: Report = {
    format: "gatequest-fork-rehearsal/1",
    network: NETWORK,
    subject:
      "GateQuest's two seed compositions, compiled from their Circuit graphs and published with the publish core of @gatequest/tapeout on CPU #0 and on a GateQuest processor created on the fork",
    statement:
      "Every transaction in this file ran on a local anvil fork of X Layer mainnet (chain 196), never on mainnet. They were sent from synthetic addresses that nobody holds a key for, which anvil impersonated, and the fork was reverted to its starting snapshot afterwards. Transaction hashes, circuit ids and the GateQuest processor exist only on that fork. Costs at the live gas price are what the same gas would cost on mainnet; nothing was paid there.",
    script: SCRIPT,
    command: `FORK_RPC=${forkUrl} UPSTREAM_RPC=${UPSTREAM_RPC} pnpm exec vitest run --config scripts/chain-spike/vitest.rehearse.config.ts`,
    startedAt,
    completedAt: new Date().toISOString(),
    outcome: problems.length === 0 ? "ok" : "failed",
    problems,
    fork: fork.record,
    liveMainnet: live,
    accounts,
    compositions,
    gatequestProcessor: creation ?? emptyCreation(undefined),
    tapeouts,
    costs,
    checks: context.checks,
    snapshot: { id: snapshotId, revertedAtEnd: reverted },
  };
  const path = writeEvidence(report);
  console.info(`evidence written to ${path}`);
  return report;
}

// ------------------------------------------------------------------------------------- environment

async function checkEnvironment(
  { fork, upstream, checks }: Context,
  live: LiveRecord,
  accounts: AccountRecord[],
): Promise<void> {
  await runCheck(
    checks,
    "env-fork",
    "FORK_RPC is a local anvil node forked from X Layer mainnet (chain 196)",
    async () => {
      const chainId = await fork.client.getChainId();
      ensure(chainId === X_LAYER.chainId, `eth_chainId is ${chainId}, not 196`);
      fork.record.gasPriceAtStartWei = await fork.client.getGasPrice();
      const { record } = fork;
      return {
        value: chainId,
        detail: `${record.client} on ${record.rpc}, chain ${chainId}, forked at block ${record.forkBlockNumber} from ${record.forkUrl} (hardfork ${record.hardFork ?? "unknown"}); eth_gasPrice ${record.gasPriceAtStartWei} wei.`,
      };
    },
  );

  await runCheck(
    checks,
    "env-upstream",
    "the fork block has the same hash on the fork and on the upstream X Layer RPC",
    async () => {
      const blockNumber = fork.record.forkBlockNumber;
      const forkBlock = await fork.client.getBlock({ blockNumber });
      fork.record.forkBlockHash = forkBlock.hash;
      const upstreamChainId = await upstream.client.getChainId();
      ensure(
        upstreamChainId === X_LAYER.chainId,
        `${upstream.url} serves chain ${upstreamChainId}, not 196`,
      );
      const upstreamHash = (await upstream.client.getBlock({ blockNumber }))
        .hash;
      fork.record.upstreamBlockHash = upstreamHash;
      ensure(
        upstreamHash === forkBlock.hash,
        `block ${blockNumber} is ${forkBlock.hash} on the fork but ${upstreamHash} on ${upstream.url}`,
      );
      return {
        value: upstreamHash,
        detail: `Block ${blockNumber} is ${upstreamHash} on both.`,
      };
    },
  );

  await runCheck(
    checks,
    "env-live-gas",
    "the live gas price of X Layer mainnet, read with cast gas-price",
    async () => {
      const args = ["gas-price", "--rpc-url", upstream.url];
      const readAt = new Date().toISOString();
      const printed = execFileSync("cast", args, {
        encoding: "utf8",
        timeout: 120_000,
      }).trim();
      upstream.requests.push({
        method: "eth_gasPrice",
        params: [],
        at: readAt,
        result: `cast ${args.join(" ")} printed ${printed}`,
      });
      ensure(
        /^[1-9][0-9]*$/.test(printed),
        `cast gas-price printed "${printed}"`,
      );
      const wei = BigInt(printed);
      const headBlock = await upstream.client.getBlockNumber({ cacheTime: 0 });
      live.gasPrice = {
        wei,
        gwei: formatGwei(wei),
        command: `cast ${args.join(" ")}`,
        readAt,
        headBlock,
      };
      return {
        value: wei,
        detail: `${wei} wei (${formatGwei(wei)} gwei) on ${upstream.url}, head block ${headBlock}.`,
      };
    },
  );

  const accountsTitle =
    "the author and the operator are fresh synthetic addresses, funded and impersonated on the fork only";
  const forkVerified = checks
    .filter((check) => check.id === "env-fork" || check.id === "env-upstream")
    .every((check) => check.pass);
  if (!forkVerified) {
    notRun(
      checks,
      "env-accounts",
      accountsTitle,
      "the fork was not verified, so nothing is written to it",
    );
    return;
  }
  await runCheck(checks, "env-accounts", accountsTitle, async () => {
    const accountFork: AccountFork = {
      readState: async (address) => {
        const [balanceWei, nonce, code] = await Promise.all([
          fork.client.getBalance({ address }),
          fork.client.getTransactionCount({ address }),
          fork.client.getCode({ address }),
        ]);
        return { balanceWei, nonce, code: code ?? "0x" };
      },
      fund: async (address, wei) => {
        await fork.request("anvil_setBalance", [address, numberToHex(wei)]);
      },
      impersonate: async (address) => {
        await fork.request("anvil_impersonateAccount", [address]);
      },
    };
    accounts.push(
      ...(await prepareFreshAccounts(
        accountFork,
        ["author", "operator"] as const,
        ONE_OKB,
      )),
    );
    return {
      value: accounts.length,
      detail: accounts
        .map(
          ({ role, address }) =>
            `${role} ${address}: balance 0, nonce 0, no code at the fork block; funded with 1 OKB on the fork.`,
        )
        .join(" "),
    };
  });
}

// ------------------------------------------------------------------------------------ compositions

async function buildComposition(
  { checks }: Context,
  spec: CompositionSpec,
): Promise<{
  record: CompositionRecord;
  composition: BuiltComposition | undefined;
}> {
  const circuit = spec.circuit();
  const record: CompositionRecord = {
    key: spec.key,
    title: spec.title,
    graph: spec.graph,
    circuit,
    modules: [...new Set(spec.refs.map((ref) => ref.module))].map(provenance),
    expected: spec.expected,
    compiled: null,
    verifyCompiled: null,
    semanticTable: null,
    netlistTable: null,
    localInfo: null,
  };

  const compiled = await runCheck(
    checks,
    `${spec.key}-compile`,
    `compile() turns the ${spec.key} graph into the specified REF-only netlist`,
    async () => {
      const result = compile(circuit);
      if (!result.ok) {
        throw new Error(
          `compile() refused the graph: ${result.issues.map((issue) => issue.message).join(" ")}`,
        );
      }
      record.compiled = result;
      const emitted = result.netlist.elements.map(describeElement).join(" ");
      const wanted = spec.refs
        .map(({ module, ins }) => describeRef(module, ins))
        .join(" ");
      ensure(
        result.netlist.nIn === spec.nIn && result.netlist.nOut === spec.nOut,
        `compile() produced nIn ${result.netlist.nIn} and nOut ${result.netlist.nOut}, not ${spec.nIn} and ${spec.nOut}`,
      );
      ensure(emitted === wanted, `compile() emitted ${emitted}, not ${wanted}`);
      ensure(
        result.nandCount === 0 && result.bufferedOutputs === 0,
        `compile() added ${result.nandCount} NANDs (${result.bufferedOutputs} output buffers)`,
      );
      return {
        value: result,
        detail: `${emitted}, ${(result.bytes.length - 2) / 2} bytes, digest ${result.digest}.`,
      };
    },
  );
  if (compiled === undefined) {
    notRun(checks, `${spec.key}-verify`, "verifyCompiled", "compile failed");
    notRun(
      checks,
      `${spec.key}-tables`,
      "local truth tables",
      "compile failed",
    );
    return { record, composition: undefined };
  }

  const verified = await runCheck(
    checks,
    `${spec.key}-verify`,
    "verifyCompiled against resolveCuratedCircuit finds the netlist equivalent to the graph on every row",
    async () => {
      const verification = verifyCompiled(
        circuit,
        compiled,
        resolveCuratedCircuit,
      );
      record.verifyCompiled = verification;
      ensure(
        verification.equivalent &&
          verification.mismatchedRows.length === 0 &&
          verification.unresolved.length === 0,
        `not equivalent: mismatched rows [${verification.mismatchedRows.join(", ")}], unresolved ${stringify(verification.unresolved)}`,
      );
      return {
        value: verification,
        detail: `Equivalent on all ${2 ** spec.nIn} rows; every REF resolved from the curated pinned netlists.`,
      };
    },
  );

  const info = await runCheck(
    checks,
    `${spec.key}-tables`,
    "the graph's truth table and the compiled netlist's both equal the expected table",
    async () => {
      const semantic = semanticTruthTable(circuit).map((row) => row.outputs);
      const netlist = netlistTruthTable(
        compiled.netlist,
        resolveCuratedCircuit,
      );
      record.semanticTable = semantic;
      record.netlistTable = netlist;
      const localInfo: CircuitInfo = {
        nIn: compiled.netlist.nIn,
        nOut: compiled.netlist.nOut,
        ...circuitStats(compiled.netlist, resolveCuratedCircuit),
      };
      record.localInfo = localInfo;
      ensure(
        sameTable(semantic, spec.expected),
        `the graph evaluates to ${stringify(semantic)}`,
      );
      ensure(
        sameTable(netlist, spec.expected),
        `the netlist evaluates to ${stringify(netlist)}`,
      );
      return {
        value: localInfo,
        detail: `Both give ${stringify(spec.expected)}; locally the circuit has ${describeInfo(localInfo)}.`,
      };
    },
  );
  return {
    record,
    composition:
      verified === undefined || info === undefined
        ? undefined
        : { spec, circuit, compiled, info },
  };
}

function pressSolution(): Circuit {
  const press = MISSIONS.find((mission) => mission.id === "press");
  if (press === undefined) {
    throw new Error("@gatequest/content has no press mission");
  }
  return press.solution;
}

function halfAdderCircuit(): Circuit {
  return {
    schemaVersion: 1,
    id: "two-author-half-adder",
    name: "Two-author half adder",
    nodes: [
      {
        id: "in-0",
        kind: "INPUT",
        name: "a",
        label: "A",
        index: 0,
        position: { x: 0, y: 0 },
      },
      {
        id: "in-1",
        kind: "INPUT",
        name: "b",
        label: "B",
        index: 1,
        position: { x: 0, y: 96 },
      },
      {
        id: "module-1",
        kind: "MODULE",
        module: toModuleBinding(getModule("xor-tapeout-1")),
        position: { x: 240, y: 0 },
      },
      {
        id: "module-2",
        kind: "MODULE",
        module: toModuleBinding(getModule("and-gatesmith-1")),
        position: { x: 240, y: 96 },
      },
      {
        id: "out-0",
        kind: "OUTPUT",
        name: "sum",
        label: "Sum",
        index: 0,
        position: { x: 480, y: 0 },
      },
      {
        id: "out-1",
        kind: "OUTPUT",
        name: "carry",
        label: "Carry",
        index: 1,
        position: { x: 480, y: 96 },
      },
    ],
    wires: [
      wire(1, "in-0:out", "module-1:i0"),
      wire(2, "in-1:out", "module-1:i1"),
      wire(3, "in-0:out", "module-2:i0"),
      wire(4, "in-1:out", "module-2:i1"),
      wire(5, "module-1:o0", "out-0:in"),
      wire(6, "module-2:o0", "out-1:in"),
    ],
  };
}

function wire(n: number, from: string, to: string): Wire {
  const pin = (spec: string): Wire["from"] => {
    const split = spec.lastIndexOf(":");
    return { node: spec.slice(0, split), pin: spec.slice(split + 1) };
  };
  return { id: `wire-${n}`, from: pin(from), to: pin(to) };
}

function provenance(key: string): ModuleProvenance {
  const {
    cpu,
    cpuIndex,
    cpuName,
    circuitId,
    author,
    gateCount,
    truthTable,
    netlist,
    pinnedAtBlock,
  } = getModule(key);
  return {
    key,
    cpu,
    cpuIndex,
    cpuName,
    circuitId,
    author,
    gateCount,
    truthTable,
    netlist,
    pinnedAtBlock,
  };
}

// -------------------------------------------------------------------------------------- tape-outs

async function rehearseTapeout(
  { fork, checks }: Context,
  target: Target,
  composition: BuiltComposition,
  author: Address,
): Promise<TapeoutRecord> {
  const { spec, compiled } = composition;
  const id = `${target.id}-${spec.key}`;
  const record: TapeoutRecord = {
    composition: spec.key,
    processor: target.label,
    cpu: target.cpu,
    author,
    before: null,
    quoteRetries: [],
    quote: null,
    transaction: null,
    forkTxHash: null,
    confirmRetries: [],
    confirmations: [],
    after: null,
    evalRows: [],
  };

  const quoted = await runCheck(
    checks,
    `${id}-quote`,
    `quoteTapeout of ${spec.key} on ${target.label} is ready: REF-only, implementation pins match, predicted id nextId + 1`,
    async () => {
      const [nextId, authorCircuitsOnProcessor, authorBalanceWei] =
        await Promise.all([
          fork.client.readContract({
            address: target.cpu,
            abi: circuitsAbi,
            functionName: "nextId",
          }),
          fork.client.readContract({
            address: target.cpu,
            abi: rehearsalAbi,
            functionName: "balanceOf",
            args: [author],
          }),
          fork.client.getBalance({ address: author }),
        ]);
      const before = { nextId, authorCircuitsOnProcessor, authorBalanceWei };
      record.before = before;
      const quote = await withTransportRetries(record.quoteRetries, () =>
        quoteTapeout({
          cpu: target.cpu,
          netlist: compiled.netlist,
          from: author,
          rpcUrls: [fork.url],
          allowLocalFork: true,
        }),
      );
      record.quote = quote;
      ensure(quote.ready, `not ready: ${quote.blockers.join(" ")}`);
      ensure(
        quote.implementation.ok,
        `implementation pins differ: ${stringify(quote.implementation.actual)}`,
      );
      ensure(
        quote.bytes === compiled.bytes,
        `the quote encodes ${quote.bytes}, compile() produced ${compiled.bytes}`,
      );
      ensure(
        quote.counts.nand === 0 &&
          quote.counts.latch === 0 &&
          quote.counts.ref === spec.refs.length,
        `not REF-only: ${stringify(quote.counts)}`,
      );
      ensure(
        quote.predictedCircuitId === nextId + 1n,
        `the dry run mints #${quote.predictedCircuitId}, but nextId() is ${nextId}`,
      );
      ensure(
        quote.expectedInfo !== null &&
          describeInfo(quote.expectedInfo) === describeInfo(composition.info),
        `the quote expects ${quote.expectedInfo === null ? "no circuitInfo" : describeInfo(quote.expectedInfo)}, the curated netlists ${describeInfo(composition.info)}`,
      );
      return {
        value: { quote, before },
        detail: `Ready at fork block ${quote.blockNumber}: the dry run mints #${quote.predictedCircuitId} (nextId ${nextId}), fee ${quote.fee} wei, gas limit ${quote.gasLimit} at ${quote.gasPrice} wei, estimated cost at most ${quote.maxCostWei} wei at that price; ${describeInfo(composition.info)} as the curated netlists predict.`,
      };
    },
  );
  if (quoted === undefined) {
    for (const step of ["publish", "paid", "eval"]) {
      notRun(checks, `${id}-${step}`, step, "the quote was not ready");
    }
    return record;
  }
  const { quote, before } = quoted;

  const published = await runCheck(
    checks,
    `${id}-publish`,
    "the wallet's transaction lands and confirmTapeout reports PUBLISHED_VERIFIED with the predicted id",
    async () => {
      const transaction = tapeoutTransaction(quote);
      record.transaction = transaction;
      const txHash = await sendFromWallet(fork, transaction.from, transaction);
      record.forkTxHash = txHash;
      const confirmation = await confirmUntilVerified(
        record.confirmations,
        record.confirmRetries,
        {
          txHash,
          quote,
          expectedTruthTable: spec.expected,
          rpcUrls: [fork.url],
          allowLocalFork: true,
        },
      );
      ensure(
        confirmation.status === "PUBLISHED_VERIFIED",
        `confirmTapeout reported ${confirmation.status}: ${whyNotVerified(confirmation)}`,
      );
      ensure(
        confirmation.circuitId === quote.predictedCircuitId,
        `minted #${confirmation.circuitId}, the dry run predicted #${quote.predictedCircuitId}`,
      );
      return {
        value: confirmation,
        detail: `Fork tx ${txHash} minted #${confirmation.circuitId} at block ${confirmation.blockNumber}, gas used ${confirmation.gasUsed} of ${transaction.gas}. ${confirmation.checks.map((check) => `${check.id} ${check.outcome}`).join(", ")}.`,
      };
    },
  );
  if (published === undefined) {
    notRun(checks, `${id}-paid`, "paid", "the tape-out was not verified");
    notRun(checks, `${id}-eval`, "eval", "the tape-out was not verified");
    return record;
  }

  await runCheck(
    checks,
    `${id}-paid`,
    "the wallet paid exactly TAPEOUT_FEE plus gas, as confirmTapeout reports, and burned no transistor",
    async () => paidCheck(fork, record, quote, before, published),
  );

  await runCheck(
    checks,
    `${id}-eval`,
    "every row evaluated on the fork, through the publish core and directly, equals the expected table",
    async () => evalCheck(fork, record, spec, published),
  );
  return record;
}

async function paidCheck(
  fork: Fork,
  record: TapeoutRecord,
  quote: TapeoutQuote,
  before: Before,
  published: PublishedTapeout,
): Promise<Checked<bigint>> {
  const { author, cpu } = record;
  const transistors = await fork.client.readContract({
    address: cpu,
    abi: circuitsAbi,
    functionName: "transistors",
  });
  const [authorBalanceWei, nand, latch] = await Promise.all([
    fork.client.getBalance({ address: author }),
    fork.client.readContract({
      address: transistors,
      abi: transistorsAbi,
      functionName: "balanceOf",
      args: [author, 0n],
    }),
    fork.client.readContract({
      address: transistors,
      abi: transistorsAbi,
      functionName: "balanceOf",
      args: [author, 1n],
    }),
  ]);
  record.after = { authorBalanceWei, nand, latch };
  const drop = before.authorBalanceWei - authorBalanceWei;
  const feePlusGas =
    (quote.fee ?? 0n) + published.gasUsed * published.effectiveGasPrice;
  ensure(
    drop === published.feePaidWei && drop === feePlusGas,
    `the balance fell by ${drop} wei; confirmTapeout reports ${published.feePaidWei}, fee + gas is ${feePlusGas}`,
  );
  const held = quote.transistors.held;
  ensure(
    held !== null && nand === held.nand && latch === held.latch,
    `transistors went from ${stringify(held)} to NAND ${nand}, LATCH ${latch}`,
  );
  return {
    value: drop,
    detail: `Balance fell by ${drop} wei = TAPEOUT_FEE ${quote.fee} + ${published.gasUsed} gas × ${published.effectiveGasPrice} wei; NAND ${nand}, LATCH ${latch} before and after.`,
  };
}

async function evalCheck(
  fork: Fork,
  record: TapeoutRecord,
  spec: CompositionSpec,
  published: PublishedTapeout,
): Promise<Checked<number>> {
  record.evalRows = await Promise.all(
    spec.expected.map(async (expectedRow, row): Promise<EvalRow> => {
      const inputs = indexToBits(row, spec.nIn);
      const packedInput = packBits(inputs);
      const returned = await fork.client.readContract({
        address: record.cpu,
        abi: circuitsAbi,
        functionName: "eval",
        args: [published.circuitId, packedInput],
      });
      const outputs = unpackBits(returned, spec.nOut);
      const viaCore = published.evaluations[row];
      const expected = [...expectedRow];
      return {
        row,
        inputs,
        expected,
        viaPublishCore:
          viaCore === undefined
            ? null
            : {
                packedInput: viaCore.packedInput,
                packedOutput: viaCore.packedOutput,
                outputs: viaCore.outputs,
                blockNumber: viaCore.blockNumber,
              },
        direct: { packedInput, returned, outputs },
        match:
          viaCore !== undefined &&
          sameBits(viaCore.outputs, expected) &&
          sameBits(outputs, expected),
      };
    }),
  );
  const wrong = record.evalRows.filter((row) => !row.match);
  ensure(
    wrong.length === 0 && published.evaluations.length === spec.expected.length,
    `${published.evaluations.length} rows through the publish core; rows that differ: ${stringify(wrong)}`,
  );
  return {
    value: record.evalRows.length,
    detail: `${record.evalRows.length} of ${record.evalRows.length} rows match ${stringify(spec.expected)}, through Multicall3 at block ${published.evaluations[0]?.blockNumber ?? "?"} and through direct eval calls.`,
  };
}

/** Plays the user's wallet: the publish core prepares the transaction and never sends it. Fork only. */
async function sendFromWallet(
  fork: Fork,
  from: Address,
  transaction: { to: Address; data: Hex; value: bigint; gas?: bigint },
): Promise<Hex> {
  const hash = await fork.request("eth_sendTransaction", [
    {
      from,
      to: transaction.to,
      data: transaction.data,
      value: numberToHex(transaction.value),
      ...(transaction.gas === undefined
        ? {}
        : { gas: numberToHex(transaction.gas) }),
      chainId: numberToHex(X_LAYER.chainId),
    },
  ]);
  if (!isHash(hash)) {
    throw new Error(`eth_sendTransaction returned ${JSON.stringify(hash)}`);
  }
  return hash;
}

async function confirmUntilVerified(
  attempts: TapeoutConfirmation[],
  retries: string[],
  options: ConfirmTapeoutOptions,
): Promise<TapeoutConfirmation> {
  for (;;) {
    const confirmation = await withTransportRetries(retries, () =>
      confirmTapeout(options),
    );
    attempts.push(confirmation);
    if (
      confirmation.status !== "PUBLISHED_UNVERIFIED" ||
      attempts.length >= CONFIRM_ATTEMPTS
    ) {
      return confirmation;
    }
  }
}

async function withTransportRetries<T>(
  log: string[],
  attempt: () => Promise<T>,
): Promise<T> {
  for (let n = 1; ; n += 1) {
    try {
      return await attempt();
    } catch (error) {
      if (
        !(error instanceof TapeoutChainError) ||
        (error.code !== "RPC_TIMEOUT" && error.code !== "RPC_UNAVAILABLE") ||
        n >= TRANSPORT_ATTEMPTS
      ) {
        throw error;
      }
      log.push(`attempt ${n}: ${error.code}: ${error.message}`);
      await sleep(TRANSPORT_RETRY_DELAY_MS);
    }
  }
}

// ---------------------------------------------------------------------------- GateQuest processor

async function createGateQuestProcessor(
  { fork, checks }: Context,
  operator: Address | undefined,
): Promise<{ record: ProcessorCreation; cpu: Address | undefined }> {
  const record = emptyCreation(operator);
  const titles = {
    create: `factory.createCPU("${GATEQUEST_PROCESSOR.name}", "${GATEQUEST_PROCESSOR.symbol}", <story>, ${GATEQUEST_PROCESSOR.transistorSupply}, ${GATEQUEST_PROCESSOR.mintPrice}) at exactly deployFee creates a processor`,
    registered:
      "the factory registers the new processor: isCPU true, cpuCount + 1, last in cpuAt",
    terms:
      "the new processor carries the requested name, symbol, story, supply and mint price, and names the operator its creator",
    code: "the new processor's proxies are byte-identical to CPU #0's, so they run the same beacon",
  };
  if (operator === undefined) {
    for (const [step, title] of Object.entries(titles)) {
      notRun(checks, `gatequest-${step}`, title, "no operator account");
    }
    return { record, cpu: undefined };
  }

  const created = await runCheck(
    checks,
    "gatequest-create",
    titles.create,
    async () => {
      const [deployFee, cpuCountBefore] = await Promise.all([
        fork.client.readContract({
          address: X_LAYER.factory,
          abi: factoryAbi,
          functionName: "deployFee",
        }),
        fork.client.readContract({
          address: X_LAYER.factory,
          abi: factoryAbi,
          functionName: "cpuCount",
        }),
      ]);
      record.deployFeeWei = deployFee;
      record.cpuCountBefore = cpuCountBefore;
      const { name, symbol, story, transistorSupply, mintPrice } =
        GATEQUEST_PROCESSOR;
      const data = encodeFunctionData({
        abi: rehearsalAbi,
        functionName: "createCPU",
        args: [name, symbol, story, transistorSupply, mintPrice],
      });
      const call = {
        from: operator,
        to: X_LAYER.factory,
        data,
        value: numberToHex(deployFee),
      };
      const [transistors, circuits] = decodeFunctionResult({
        abi: rehearsalAbi,
        functionName: "createCPU",
        data: hexData(
          await fork.request("eth_call", [call, "latest"]),
          "the createCPU dry run",
        ),
      });
      record.dryRun = { transistors, circuits };
      record.gasEstimate = hexQuantity(
        await fork.request("eth_estimateGas", [call, "latest"]),
        "eth_estimateGas",
      );
      const balanceBefore = await fork.client.getBalance({ address: operator });
      const txHash = await sendFromWallet(fork, operator, {
        to: X_LAYER.factory,
        data,
        value: deployFee,
      });
      record.forkTxHash = txHash;
      const receipt = await fork.client.waitForTransactionReceipt({
        hash: txHash,
      });
      record.receipt = {
        status: receipt.status,
        blockNumber: receipt.blockNumber,
        gasUsed: receipt.gasUsed,
        effectiveGasPrice: receipt.effectiveGasPrice,
      };
      ensure(receipt.status === "success", `createCPU reverted on the fork`);
      const [event] = parseEventLogs({
        abi: rehearsalAbi,
        eventName: "CPUCreated",
        logs: receipt.logs.filter((log) =>
          sameAddress(log.address, X_LAYER.factory),
        ),
      });
      ensure(event !== undefined, "the factory emitted no CPUCreated");
      record.event = event.args;
      record.operatorPaidWei =
        balanceBefore - (await fork.client.getBalance({ address: operator }));
      ensure(
        sameAddress(event.args.circuits, circuits) &&
          sameAddress(event.args.transistors, transistors) &&
          sameAddress(event.args.creator, operator),
        `CPUCreated ${stringify(event.args)} does not match the dry run ${stringify(record.dryRun)} and creator ${operator}`,
      );
      ensure(
        event.args.name === name &&
          event.args.supply === transistorSupply &&
          event.args.mintPrice === mintPrice,
        `CPUCreated reports ${stringify(event.args)}`,
      );
      const gasPaid = receipt.gasUsed * receipt.effectiveGasPrice;
      ensure(
        record.operatorPaidWei === deployFee + gasPaid,
        `the operator paid ${record.operatorPaidWei} wei, not deployFee ${deployFee} + gas ${gasPaid}`,
      );
      return {
        value: { circuits, transistors },
        detail: `Fork tx ${txHash}: circuits ${circuits}, transistors ${transistors}, creator ${operator}; paid exactly deployFee ${deployFee} wei + ${receipt.gasUsed} gas × ${receipt.effectiveGasPrice} wei (estimate ${record.gasEstimate}).`,
      };
    },
  );
  if (created === undefined) {
    for (const step of ["registered", "terms", "code"] as const) {
      notRun(checks, `gatequest-${step}`, titles[step], "createCPU failed");
    }
    return { record, cpu: undefined };
  }
  const { circuits, transistors } = created;

  const registered = await runCheck(
    checks,
    "gatequest-registered",
    titles.registered,
    async () => {
      const [isCPU, cpuCountAfter] = await Promise.all([
        fork.client.readContract({
          address: X_LAYER.factory,
          abi: factoryAbi,
          functionName: "isCPU",
          args: [circuits],
        }),
        fork.client.readContract({
          address: X_LAYER.factory,
          abi: factoryAbi,
          functionName: "cpuCount",
        }),
      ]);
      const cpuIndex = cpuCountAfter - 1n;
      const last = await fork.client.readContract({
        address: X_LAYER.factory,
        abi: factoryAbi,
        functionName: "cpuAt",
        args: [cpuIndex],
      });
      record.registration = { isCPU, cpuCountAfter, cpuIndex };
      ensure(isCPU, `factory.isCPU(${circuits}) is false`);
      ensure(
        record.cpuCountBefore !== null &&
          cpuCountAfter === record.cpuCountBefore + 1n,
        `cpuCount went from ${record.cpuCountBefore} to ${cpuCountAfter}`,
      );
      ensure(
        sameAddress(last, circuits),
        `cpuAt(${cpuIndex}) is ${last}, not ${circuits}`,
      );
      return {
        value: cpuIndex,
        detail: `Registered as CPU #${cpuIndex} (cpuCount ${record.cpuCountBefore} -> ${cpuCountAfter}).`,
      };
    },
  );

  const terms = await runCheck(
    checks,
    "gatequest-terms",
    titles.terms,
    async () => {
      const [name, symbol, story, supplyCap, mintPrice, creator] =
        await Promise.all([
          fork.client.readContract({
            address: circuits,
            abi: circuitsAbi,
            functionName: "name",
          }),
          fork.client.readContract({
            address: circuits,
            abi: circuitsAbi,
            functionName: "symbol",
          }),
          fork.client.readContract({
            address: transistors,
            abi: rehearsalAbi,
            functionName: "story",
          }),
          fork.client.readContract({
            address: transistors,
            abi: transistorsAbi,
            functionName: "supplyCap",
          }),
          fork.client.readContract({
            address: transistors,
            abi: transistorsAbi,
            functionName: "mintPrice",
          }),
          fork.client.readContract({
            address: transistors,
            abi: transistorsAbi,
            functionName: "creator",
          }),
        ]);
      record.terms = { name, symbol, story, supplyCap, mintPrice, creator };
      const wanted = GATEQUEST_PROCESSOR;
      ensure(
        name === wanted.name &&
          symbol === wanted.symbol &&
          story === wanted.story &&
          supplyCap === wanted.transistorSupply &&
          mintPrice === wanted.mintPrice &&
          sameAddress(creator, operator),
        `it reads ${stringify(record.terms)}`,
      );
      return {
        value: record.terms,
        detail: `"${name}" (${symbol}), story "${story}", supplyCap ${supplyCap}, mintPrice ${mintPrice}, creator ${creator}.`,
      };
    },
  );

  const code = await runCheck(
    checks,
    "gatequest-code",
    titles.code,
    async () => {
      const codeHash = async (address: Address): Promise<Hex> => {
        const runtime = await fork.client.getCode({ address });
        ensure(runtime !== undefined, `${address} has no code on the fork`);
        return keccak256(runtime);
      };
      const cpu0Transistors = await fork.client.readContract({
        address: CPU0,
        abi: circuitsAbi,
        functionName: "transistors",
      });
      const [ours, theirs, oursTransistors, theirsTransistors] =
        await Promise.all([
          codeHash(circuits),
          codeHash(CPU0),
          codeHash(transistors),
          codeHash(cpu0Transistors),
        ]);
      record.code = {
        circuitsProxyCodeHash: ours,
        transistorsProxyCodeHash: oursTransistors,
        cpu0CircuitsProxyCodeHash: theirs,
        cpu0TransistorsProxyCodeHash: theirsTransistors,
      };
      ensure(
        ours === theirs && oursTransistors === theirsTransistors,
        `code hashes differ: ${stringify(record.code)}`,
      );
      return {
        value: ours,
        detail: `circuits proxy ${ours} and transistors proxy ${oursTransistors}, the same as CPU #0's. A BeaconProxy keeps its beacon in its code, so both delegate to the beacons whose implementations the quotes check against the pins.`,
      };
    },
  );

  return {
    record,
    cpu:
      registered === undefined || terms === undefined || code === undefined
        ? undefined
        : circuits,
  };
}

function emptyCreation(operator: Address | undefined): ProcessorCreation {
  return {
    args: GATEQUEST_PROCESSOR,
    creator: operator ?? null,
    deployFeeWei: null,
    cpuCountBefore: null,
    dryRun: null,
    gasEstimate: null,
    forkTxHash: null,
    receipt: null,
    event: null,
    operatorPaidWei: null,
    registration: null,
    terms: null,
    code: null,
  };
}

// ------------------------------------------------------------------------------------- live costs

async function checkLiveFees(
  { upstream, checks }: Context,
  live: LiveRecord,
  tapeouts: readonly TapeoutRecord[],
  creation: ProcessorCreation | undefined,
): Promise<void> {
  await runCheck(
    checks,
    "live-fees",
    "mainnet charges what the fork did: the same TAPEOUT_FEE and deployFee, no L1 data fee and no operator fee",
    async () => {
      const head = await upstream.client.getBlockNumber({ cacheTime: 0 });
      const { client } = upstream;
      const [tapeoutFee, deployFee, baseFeeScalar, blobBaseFeeScalar] =
        await Promise.all([
          client.readContract({
            address: CPU0,
            abi: circuitsAbi,
            functionName: "TAPEOUT_FEE",
            blockNumber: head,
          }),
          client.readContract({
            address: X_LAYER.factory,
            abi: factoryAbi,
            functionName: "deployFee",
            blockNumber: head,
          }),
          client.readContract({
            address: GAS_PRICE_ORACLE,
            abi: gasPriceOracleAbi,
            functionName: "baseFeeScalar",
            blockNumber: head,
          }),
          client.readContract({
            address: GAS_PRICE_ORACLE,
            abi: gasPriceOracleAbi,
            functionName: "blobBaseFeeScalar",
            blockNumber: head,
          }),
        ]);
      live.fees = {
        block: head,
        tapeoutFeeCpu0Wei: tapeoutFee,
        deployFeeWei: deployFee,
      };
      live.l1DataFee = { baseFeeScalar, blobBaseFeeScalar };
      const measured = [
        ...new Set([
          ...tapeouts.flatMap((tapeout) => {
            const confirmation = tapeout.confirmations.at(-1);
            return confirmation !== undefined && "gasUsed" in confirmation
              ? [confirmation.gasUsed]
              : [];
          }),
          ...(creation?.receipt ? [creation.receipt.gasUsed] : []),
        ]),
      ];
      for (const gasUsed of measured) {
        const feeWei = await client.readContract({
          address: GAS_PRICE_ORACLE,
          abi: gasPriceOracleAbi,
          functionName: "getOperatorFee",
          args: [gasUsed],
          blockNumber: head,
        });
        live.operatorFees.push({ gasUsed, feeWei });
      }
      const forkTapeoutFees = new Set(
        tapeouts.flatMap((tapeout) =>
          tapeout.quote?.fee == null ? [] : [tapeout.quote.fee],
        ),
      );
      ensure(
        forkTapeoutFees.size === 1 && forkTapeoutFees.has(tapeoutFee),
        `TAPEOUT_FEE is ${tapeoutFee} on mainnet, ${[...forkTapeoutFees].join(" / ")} in the fork's quotes`,
      );
      ensure(
        creation?.deployFeeWei === deployFee,
        `deployFee is ${deployFee} on mainnet, ${creation?.deployFeeWei ?? "unread"} on the fork`,
      );
      ensure(
        baseFeeScalar === 0 && blobBaseFeeScalar === 0,
        `L1 data fee scalars are ${baseFeeScalar} and ${blobBaseFeeScalar}, so mainnet adds an L1 data fee this rehearsal does not price`,
      );
      ensure(
        live.operatorFees.every(({ feeWei }) => feeWei === 0n),
        `getOperatorFee is not zero: ${stringify(live.operatorFees)}`,
      );
      return {
        value: head,
        detail: `At mainnet block ${head}: TAPEOUT_FEE ${tapeoutFee} wei, deployFee ${deployFee} wei, as on the fork; baseFeeScalar ${baseFeeScalar}, blobBaseFeeScalar ${blobBaseFeeScalar}; getOperatorFee 0 for ${measured.join(", ")} gas.`,
      };
    },
  );
}

function costsOf(
  tapeouts: readonly TapeoutRecord[],
  creation: ProcessorCreation | undefined,
  live: LiveRecord,
): CostRecord[] {
  const operatorFee = (gasUsed: bigint): bigint | null =>
    live.operatorFees.find((fee) => fee.gasUsed === gasUsed)?.feeWei ?? null;
  const l1DataFeeWei =
    live.l1DataFee !== null &&
    live.l1DataFee.baseFeeScalar === 0 &&
    live.l1DataFee.blobBaseFeeScalar === 0
      ? 0n
      : null;
  const cost = ({ forkGasPrice, ...measured }: MeasuredCost): CostRecord => {
    const { valueWei, gasUsed, gasLimit } = measured;
    const forkTotal = valueWei + gasUsed * forkGasPrice;
    const liveGasPrice = live.gasPrice?.wei;
    const liveExtras = (l1DataFeeWei ?? 0n) + (operatorFee(gasUsed) ?? 0n);
    const liveTotal =
      liveGasPrice === undefined
        ? undefined
        : valueWei + gasUsed * liveGasPrice + liveExtras;
    return {
      ...measured,
      atForkGasPrice: {
        gasPriceWei: forkGasPrice,
        totalWei: forkTotal,
        totalOkb: formatEther(forkTotal),
      },
      atLiveGasPrice:
        liveGasPrice === undefined || liveTotal === undefined
          ? null
          : {
              gasPriceWei: liveGasPrice,
              l1DataFeeWei,
              operatorFeeWei: operatorFee(gasUsed),
              totalWei: liveTotal,
              totalOkb: formatEther(liveTotal),
              maxAtGasLimitOkb:
                gasLimit === null
                  ? null
                  : formatEther(
                      valueWei + gasLimit * liveGasPrice + liveExtras,
                    ),
            },
    };
  };

  const costs = tapeouts.flatMap((tapeout): CostRecord[] => {
    const confirmation = tapeout.confirmations.at(-1);
    if (
      confirmation === undefined ||
      !("circuitId" in confirmation) ||
      confirmation.circuitId === null ||
      tapeout.quote?.fee == null
    ) {
      return [];
    }
    const { before } = tapeout;
    return [
      cost({
        action: `tapeout ${tapeout.composition} on ${tapeout.processor}`,
        composition: tapeout.composition,
        processor: tapeout.processor,
        valueWei: tapeout.quote.fee,
        gasUsed: confirmation.gasUsed,
        gasLimit: tapeout.quote.gasLimit,
        forkGasPrice: confirmation.effectiveGasPrice,
        firstCircuitOfSender:
          before === null ? null : before.authorCircuitsOnProcessor === 0n,
        firstCircuitOnProcessor: before === null ? null : before.nextId === 0n,
      }),
    ];
  });
  if (creation?.receipt != null && creation.deployFeeWei !== null) {
    costs.push(
      cost({
        action: "createCPU of the GateQuest processor",
        composition: null,
        processor: "factory",
        valueWei: creation.deployFeeWei,
        gasUsed: creation.receipt.gasUsed,
        gasLimit: null,
        forkGasPrice: creation.receipt.effectiveGasPrice,
        firstCircuitOfSender: null,
        firstCircuitOnProcessor: null,
      }),
    );
  }
  return costs;
}

// ----------------------------------------------------------------------------------------- RPC

async function connectFork(url: string): Promise<Fork> {
  if (!LOCAL_HOSTS.has(new URL(url).hostname)) {
    throw new Error(`FORK_RPC must be a local anvil node, got ${url}`);
  }
  const request = (
    method: string,
    params: readonly unknown[],
  ): Promise<unknown> => jsonRpc(url, method, params);
  const info = await nodeInfoOnceListening(url);
  const environment = isRecord(info) ? info.environment : undefined;
  const forkConfig = isRecord(info) ? info.forkConfig : undefined;
  if (
    !isRecord(environment) ||
    environment.chainId !== X_LAYER.chainId ||
    !isRecord(forkConfig) ||
    typeof forkConfig.forkBlockNumber !== "number" ||
    typeof forkConfig.forkUrl !== "string"
  ) {
    throw new Error(
      `${url} is not an anvil fork of X Layer (chain 196): ${JSON.stringify(info)}`,
    );
  }
  const clientVersion = await request("web3_clientVersion", []);
  return {
    url,
    request,
    client: createPublicClient({
      transport: http(url, { timeout: RPC_TIMEOUT_MS }),
      pollingInterval: 100,
    }),
    record: {
      rpc: url,
      client: String(clientVersion),
      chainId: X_LAYER.chainId,
      hardFork:
        isRecord(info) && typeof info.hardFork === "string"
          ? info.hardFork
          : null,
      forkUrl: forkConfig.forkUrl,
      forkBlockNumber: BigInt(forkConfig.forkBlockNumber),
      forkBlockHash: null,
      upstreamRpc: UPSTREAM_RPC,
      upstreamBlockHash: null,
      gasPriceAtStartWei: null,
    },
  };
}

/**
 * anvil_nodeInfo, asked until the node accepts connections. anvil --silent prints nothing, not
 * even that it is listening, and it fetches the fork block before it opens its port.
 */
async function nodeInfoOnceListening(url: string): Promise<unknown> {
  const deadline = Date.now() + NODE_START_TIMEOUT_MS;
  for (;;) {
    try {
      return await jsonRpc(url, "anvil_nodeInfo", []);
    } catch (error) {
      if (!isConnectionRefused(error) || Date.now() > deadline) throw error;
      await sleep(NODE_POLL_MS);
    }
  }
}

function isConnectionRefused(error: unknown): boolean {
  return (
    error instanceof TypeError &&
    isRecord(error.cause) &&
    error.cause.code === "ECONNREFUSED"
  );
}

/** A client for mainnet that can only send LIVE_READ_METHODS, and logs every request with its answer. */
function createUpstream(url: string): Upstream {
  const requests: LiveRequest[] = [];
  const request = async ({
    method,
    params,
  }: {
    method: string;
    params?: unknown;
  }): Promise<unknown> => {
    if (!LIVE_READ_METHODS.has(method)) {
      throw new Error(
        `${method} is never sent to ${url}; mainnet only gets ${[...LIVE_READ_METHODS].join(", ")}`,
      );
    }
    const list: readonly unknown[] = Array.isArray(params) ? params : [];
    const at = new Date().toISOString();
    try {
      const result = await jsonRpc(url, method, list);
      requests.push({ method, params: list, at, result });
      return result;
    } catch (error) {
      requests.push({ method, params: list, at, error: messageOf(error) });
      throw error;
    }
  };
  return {
    url,
    requests,
    client: createPublicClient({
      transport: custom({ request }, { retryCount: 0 }),
    }),
  };
}

/** One JSON-RPC request. A busy public RPC answers 429/5xx or -32016 "over rate limit"; those are retried. */
async function jsonRpc(
  url: string,
  method: string,
  params: readonly unknown[],
): Promise<unknown> {
  for (let attempt = 1; ; attempt += 1) {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: attempt, method, params }),
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
    const busy = response.status === 429 || response.status >= 500;
    const body: unknown = busy ? undefined : await response.json();
    const error = isRecord(body) && isRecord(body.error) ? body.error : null;
    if ((busy || error?.code === -32016) && attempt < 6) {
      await sleep(500 * 2 ** attempt);
      continue;
    }
    if (busy) throw new Error(`${method} on ${url}: HTTP ${response.status}`);
    if (error !== null) {
      throw new Error(
        `${method} on ${url} failed: ${String(error.message)} ${error.data === undefined ? "" : JSON.stringify(error.data)}`.trim(),
      );
    }
    if (!isRecord(body) || !("result" in body)) {
      throw new Error(`${method} on ${url} answered ${JSON.stringify(body)}`);
    }
    return body.result;
  }
}

// ------------------------------------------------------------------------------------- harness

async function runCheck<T>(
  checks: CheckResult[],
  id: string,
  title: string,
  run: () => Promise<Checked<T>>,
): Promise<T | undefined> {
  const started = Date.now();
  try {
    const { value, detail } = await run();
    checks.push({ id, title, pass: true, detail, ms: Date.now() - started });
    console.info(`PASS ${id}: ${detail}`);
    return value;
  } catch (error) {
    const detail = messageOf(error);
    checks.push({ id, title, pass: false, detail, ms: Date.now() - started });
    console.info(`FAIL ${id}: ${detail}`);
    return undefined;
  }
}

function notRun(
  checks: CheckResult[],
  id: string,
  title: string,
  reason: string,
): void {
  checks.push({ id, title, pass: false, detail: `Not run: ${reason}.`, ms: 0 });
  console.info(`SKIP ${id}: ${reason}`);
}

/** Records every step of a tape-out that did not run, so a skipped one is never mistaken for one that passed. */
function tapeoutNotRun(
  { checks }: Context,
  target: Target,
  { spec }: BuiltComposition,
  reason: string,
): void {
  for (const step of ["quote", "publish", "paid", "eval"]) {
    notRun(
      checks,
      `${target.id}-${spec.key}-${step}`,
      `${step} of ${spec.key} on ${target.label}`,
      reason,
    );
  }
}

function ensure(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/** Writes the report to a new file; an earlier run's evidence is never replaced. */
function writeEvidence(report: Report): string {
  const target =
    process.env.REHEARSAL_OUT ?? rehearsalEvidencePath(report.startedAt);
  const path = isAbsolute(target) ? target : resolve(REPO_ROOT, target);
  writeNewFile(path, `${stringify(report, 2)}\n`);
  return path;
}

// ------------------------------------------------------------------------------------- helpers

function describeElement(element: Element): string {
  switch (element.op) {
    case "REF":
      return `REF(${element.cpu.toLowerCase()} #${element.id}, ${element.nIns} in, ${element.nOuts} out, ins [${element.ins.join(", ")}])`;
    case "NAND":
      return `NAND(${element.a}, ${element.b})`;
    case "LATCH":
      return `LATCH(${element.d})`;
  }
}

function describeRef(key: string, ins: readonly number[]): string {
  const module = getModule(key);
  return describeElement({
    op: "REF",
    cpu: module.cpu,
    id: BigInt(module.circuitId),
    nIns: module.nIn,
    nOuts: module.nOut,
    ins: [...ins],
  });
}

function whyNotVerified(confirmation: TapeoutConfirmation): string {
  switch (confirmation.status) {
    case "PENDING":
      return confirmation.reason;
    case "PUBLISH_FAILED":
      return confirmation.reason;
    default:
      return confirmation.checks
        .filter((check) => check.outcome !== "pass")
        .map((check) => `${check.id} ${check.outcome}: ${check.detail}`)
        .join(" ");
  }
}

function describeInfo(info: CircuitInfo): string {
  return `nIn ${info.nIn}, nOut ${info.nOut}, nState ${info.nState}, gateCount ${info.gateCount}`;
}

function sameBits(
  actual: readonly (Bit | Signal)[],
  expected: readonly Bit[] | undefined,
): boolean {
  return (
    expected !== undefined &&
    actual.length === expected.length &&
    actual.every((bit, i) => bit === expected[i])
  );
}

function sameTable(
  actual: readonly (readonly (Bit | Signal)[])[],
  expected: readonly (readonly Bit[])[],
): boolean {
  return (
    actual.length === expected.length &&
    actual.every((row, i) => sameBits(row, expected[i]))
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sameAddress(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isHash(value: unknown): value is Hex {
  return typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value);
}

function hexData(value: unknown, what: string): Hex {
  if (typeof value !== "string" || !/^0x(?:[0-9a-fA-F]{2})*$/.test(value)) {
    throw new Error(`${what} returned ${JSON.stringify(value)}, not hex data`);
  }
  return `0x${value.slice(2)}`;
}

function hexQuantity(value: unknown, what: string): bigint {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]+$/.test(value)) {
    throw new Error(
      `${what} returned ${JSON.stringify(value)}, not a quantity`,
    );
  }
  return BigInt(value);
}

function stringify(value: unknown, indent?: number): string {
  return JSON.stringify(
    value,
    (_key, item: unknown) =>
      typeof item === "bigint" ? item.toString() : item,
    indent,
  );
}
