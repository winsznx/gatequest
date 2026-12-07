/**
 * publish-seeds.mjs: tapes out GateQuest's two seeded parents on X Layer mainnet from GateQuest's
 * deployer key, then reads each back with confirmTapeout.
 *
 *   node packages/content/scripts/publish-seeds.mjs            quote and dry-run only, sends nothing
 *   node packages/content/scripts/publish-seeds.mjs --send     send each ready tape-out, one at a time
 *   --only <key>      press-interlock or two-author-half-adder
 *   --cpu <address>   host processor (default CPU #0, OnlyTestXLayer)
 *
 * The key comes from GATEQUEST_DEPLOYER_PRIVATE_KEY in the repo's gitignored .env and is never
 * printed. Learners never use this path: they publish from the app with their own wallet.
 *
 * Each parent is the mission's own solution graph, compiled with @gatequest/logic and checked with
 * verifyCompiled against the curated pinned netlists. quoteTapeout dry-runs the exact transaction
 * against the live chain (implementation pins, child circuits, live TAPEOUT_FEE, gas). A parent is
 * sent only when its quote is ready, REF-only, and the running total of quoted maximum costs stays
 * within the account's balance. Every quote, hash and confirmation is written to
 * evidence/chain/publish-seeds-<UTC time>.json, failures included.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { REPO_DIR, writeRepoFile } from "./chain-rpc.mjs";
import { registerWorkspaceTypeScript } from "./workspace-typescript.mjs";

registerWorkspaceTypeScript();

const viem = await import("viem");
const { privateKeyToAccount } = await import("viem/accounts");
const tapeout = await import("@gatequest/tapeout");
const logic = await import("@gatequest/logic");
const { MISSIONS } = await import("../src/missions.ts");
const { resolveCuratedCircuit } = await import("../src/modules.ts");

const CPU0 = "0x839bdD6fa7A66416A609A735e11DE5411B98574e";
const KEYS = ["press-interlock", "two-author-half-adder"];

const { values } = parseArgs({
  options: {
    send: { type: "boolean", default: false },
    only: { type: "string" },
    cpu: { type: "string" },
  },
});
if (values.only !== undefined && !KEYS.includes(values.only)) {
  fail(`--only takes ${KEYS.join(" or ")}`);
}
const cpu = viem.getAddress(values.cpu ?? CPU0);

const envFile = path.join(REPO_DIR, ".env");
if (!existsSync(envFile))
  fail(".env with GATEQUEST_DEPLOYER_PRIVATE_KEY is missing");
process.loadEnvFile(envFile);
const secret = process.env.GATEQUEST_DEPLOYER_PRIVATE_KEY;
if (secret === undefined || !/^0x[0-9a-fA-F]{64}$/.test(secret)) {
  fail("GATEQUEST_DEPLOYER_PRIVATE_KEY in .env is not a 32-byte hex key");
}
const account = privateKeyToAccount(secret);

const chain = viem.defineChain({
  id: tapeout.X_LAYER.chainId,
  name: "X Layer",
  nativeCurrency: { name: "OKB", symbol: "OKB", decimals: 18 },
  rpcUrls: { default: { http: [...tapeout.X_LAYER.rpcUrls] } },
});
const transport = viem.http(tapeout.X_LAYER.rpcUrls[0], { retryCount: 3 });
const publicClient = viem.createPublicClient({ chain, transport });
const wallet = viem.createWalletClient({ account, chain, transport });

const startedAt = new Date();
const evidence = {
  script: "packages/content/scripts/publish-seeds.mjs",
  network: "X Layer mainnet (chain 196)",
  mode: values.send ? "send" : "dry-run",
  startedAt: startedAt.toISOString(),
  from: account.address,
  cpu,
  balanceAtStartWei: null,
  parents: [],
};

try {
  const balance = await publicClient.getBalance({ address: account.address });
  evidence.balanceAtStartWei = balance;
  log(
    `from ${account.address}, balance ${viem.formatEther(balance)} OKB, host ${cpu}`,
  );
  let budget = balance;

  for (const key of values.only === undefined ? KEYS : [values.only]) {
    const record = { key, steps: [] };
    evidence.parents.push(record);
    const mission = MISSIONS.find((m) => m.seeded?.compositionKey === key);
    if (mission === undefined) throw new Error(`no mission seeds ${key}`);

    const compiled = logic.compile(mission.solution);
    if (!compiled.ok) {
      throw new Error(
        `${key}: compile refused: ${compiled.issues.map((i) => i.message).join(" ")}`,
      );
    }
    const verified = logic.verifyCompiled(
      mission.solution,
      compiled,
      resolveCuratedCircuit,
    );
    record.verifyCompiled = verified;
    if (!verified.equivalent)
      throw new Error(`${key}: compiled netlist differs from the graph`);
    record.bytes = compiled.bytes;

    const quote = await tapeout.quoteTapeout({
      cpu,
      netlist: compiled.netlist,
      from: account.address,
    });
    record.quote = quote;
    const refOnly =
      quote.counts.nand === 0 &&
      quote.counts.latch === 0 &&
      quote.counts.ref > 0;
    log(
      `${key}: block ${quote.blockNumber}, ready ${quote.ready}, predicted #${quote.predictedCircuitId}, ` +
        `fee ${fmt(quote.fee)} OKB, gas ${quote.gasLimit} @ ${quote.gasPrice} wei, max ${fmt(quote.maxCostWei)} OKB, ` +
        `refs ${quote.counts.ref}, nand ${quote.counts.nand}`,
    );
    if (!quote.ready) {
      record.outcome = "NOT_READY";
      log(`${key}: blocked: ${quote.blockers.join(" ")}`);
      continue;
    }
    if (!refOnly)
      throw new Error(`${key}: not REF-only, refusing to spend transistors`);
    if (quote.bytes !== compiled.bytes)
      throw new Error(`${key}: quote bytes differ from compile()`);
    if (quote.maxCostWei === null || quote.maxCostWei > budget) {
      record.outcome = "OVER_BUDGET";
      log(
        `${key}: max cost ${fmt(quote.maxCostWei)} OKB exceeds remaining ${fmt(budget)} OKB, not sending`,
      );
      continue;
    }
    if (!values.send) {
      record.outcome = "DRY_RUN_READY";
      budget -= quote.maxCostWei;
      continue;
    }

    const tx = tapeout.tapeoutTransaction(quote);
    const hash = await wallet.sendTransaction({
      to: tx.to,
      data: tx.data,
      value: tx.value,
      gas: tx.gas,
      gasPrice: quote.gasPrice,
    });
    record.txHash = hash;
    log(`${key}: sent ${hash}`);

    let confirmation = null;
    for (let attempt = 1; attempt <= 4; attempt++) {
      confirmation = await tapeout.confirmTapeout({
        txHash: hash,
        quote,
        expectedTruthTable: mission.expected,
      });
      record.steps.push({ attempt, status: confirmation.status });
      if (
        confirmation.status === "PUBLISHED_VERIFIED" ||
        confirmation.status === "FAILED"
      )
        break;
      await new Promise((r) => setTimeout(r, 4000));
    }
    record.confirmation = confirmation;
    record.outcome = confirmation.status;
    log(
      `${key}: ${confirmation.status}${confirmation.circuitId === undefined ? "" : ` circuit #${confirmation.circuitId}`}`,
    );
    budget = await publicClient.getBalance({ address: account.address });
    if (confirmation.status !== "PUBLISHED_VERIFIED") break;
  }
} catch (error) {
  evidence.error = error instanceof Error ? error.message : String(error);
  log(`error: ${evidence.error}`);
  process.exitCode = 1;
} finally {
  evidence.finishedAt = new Date().toISOString();
  const stamp = startedAt
    .toISOString()
    .replace(/\.\d+Z$/, "Z")
    .replaceAll(":", "-");
  const file = `evidence/chain/publish-seeds-${evidence.mode}-${stamp}.json`;
  await writeRepoFile(file, `${JSON.stringify(evidence, jsonValue, 2)}\n`);
  log(`wrote ${file}`);
}

function jsonValue(_key, value) {
  return typeof value === "bigint" ? value.toString() : value;
}

function fmt(wei) {
  return wei === null || wei === undefined ? "?" : viem.formatEther(wei);
}

function log(message) {
  console.error(`[publish-seeds] ${message}`);
}

function fail(message) {
  log(message);
  process.exit(2);
}
