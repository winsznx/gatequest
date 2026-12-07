/**
 * pin-seeds.mjs: pins GateQuest's own TapeOut processor, and the parent circuits the GateQuest
 * team taped out on the seed host, into src/gatequest.generated.json, from what X Layer returns.
 * The seed host is the pinned GateQuest processor, or X Layer CPU #0 (OnlyTestXLayer) while there
 * is none: since TapeOut's factory upgrade (found 2026-12-07) createCPU charges 0.1 BEM, an
 * ERC-20, rather than OKB.
 *
 * USAGE
 *   pnpm --filter @gatequest/content pin-seeds --processor-tx <hash>
 *   pnpm --filter @gatequest/content pin-seeds --tapeout-tx <hash> --key <seeded key>
 *
 *   --dry-run        read and check everything and print it; write nothing at all
 *   --cpu <address>  with --dry-run, read the TapedOut event from this processor instead of the
 *                    seed host, so the read path can be tried on any tape-out
 *   --json           print the facts, checks and entry as JSON on stdout, and the log on stderr
 *
 *   The seeded keys are the ones the missions name: press-interlock, two-author-half-adder.
 *   PIN_BLOCK=<n>              read at block n instead of 10 blocks behind the head
 *   XLAYER_RPC=<url>           primary endpoint (default https://rpc.xlayer.tech)
 *   XLAYER_FALLBACK_RPC=<url>  used for a request the primary keeps failing (default https://xlayerrpc.okx.com)
 *
 * READ-ONLY
 *   Sends only eth_chainId, eth_blockNumber, eth_getBlockByNumber, eth_getTransactionReceipt,
 *   eth_getTransactionByHash, eth_getCode and eth_call, to public https endpoints only. It never
 *   signs or broadcasts a transaction and holds no key. GateQuest's deployer key sends the seed
 *   tapeouts (scripts/publish-seeds), learners publish from their own wallet in the app, and this
 *   script only reads what landed.
 *
 * WHAT IT CHECKS (this script reads; src/seed-receipts.ts parses and src/seed-checks.ts decides)
 *   --processor-tx  The receipt succeeded; the transaction is a createCPU call to the TapeOut factory;
 *                   the factory emitted exactly one CPUCreated, whose creator is the sender and whose
 *                   name, supply and price are the call's. At the pinned block: factory.isCPU is
 *                   true and cpuAt lists the processor among the indexes its block added; the
 *                   processor's code hash is the reviewed processor proxy's and its transistors
 *                   contract's the reviewed transistors proxy's (CPU #0's is read for the record);
 *                   the two contracts point at each other, the factory
 *                   and the creator; name, symbol, supply and price read back as created; and the
 *                   name and symbol are the ones chosen for GateQuest.
 *   --tapeout-tx    The receipt succeeded; the transaction is a tapeout call sent straight to the
 *                   seed host; that processor alone emitted exactly one TapedOut, whose author
 *                   is the sender, and minted the circuit to it. At the pinned block: the processor
 *                   is registered and runs the reviewed proxy; netlist(id) is the bytes the call
 *                   carried and circuitInfo matches the call and the event; the netlist decodes to
 *                   REF records only, each to a curated module whose processor is registered and
 *                   whose netlist and circuitInfo are the pinned ones, by an author other than the
 *                   parent's; TapeOut's checks pass locally; eval of every input row equals the
 *                   local TAP-02 truth table; and the parent is the keyed mission's: its table is
 *                   the mission's and it reuses exactly the mission's modules.
 *   Every check is printed. When one fails, src/ is not touched, and outside a dry run what was
 *   read is archived in evidence/chain/seed-<key>-failed-<time>.json ("processor" is the key of a
 *   --processor-tx). Otherwise the whole seeds file is checked with gatequestSeedsSchema and the
 *   pinned block's hash read again, then src/gatequest.generated.json and
 *   evidence/chain/seed-<key>.json (every request with its raw answer) are written.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  aggregate,
  errorText,
  evidenceJson,
  formatJson,
  PinError,
  pinBlock,
  REPO_DIR,
  RpcClient,
  readBlock,
  readValue,
  viem,
  writeRepoFile,
} from "./chain-rpc.mjs";
import { registerWorkspaceTypeScript } from "./workspace-typescript.mjs";

registerWorkspaceTypeScript();

const tapeout = await import("@gatequest/tapeout");
const seedReceipts = await import("../src/seed-receipts.ts");
const { checkComposition, checkProcessorCreation } = await import(
  "../src/seed-checks.ts"
);
const { gatequestSeedsSchema } = await import("../src/gatequest-schema.ts");
const { MISSIONS } = await import("../src/missions.ts");
const { FALLBACK_SEED_HOST } = await import("../src/gatequest.ts");

const { X_LAYER, circuitsAbi, factoryAbi, transistorsAbi } = tapeout;
const { processorWiringAbi } = seedReceipts;

const SCRIPT_FILE = "packages/content/scripts/pin-seeds.mjs";
const SEEDS_FILE = "packages/content/src/gatequest.generated.json";
const PRIMARY_RPC = process.env.XLAYER_RPC ?? X_LAYER.rpcUrls[0];
const FALLBACK_RPC =
  process.env.XLAYER_FALLBACK_RPC ?? "https://xlayerrpc.okx.com";
const PIN_BLOCK = process.env.PIN_BLOCK;
/** Keeps the reads a few blocks behind the tip, where every public node has the state. */
const CONFIRMATIONS = 10n;
/** Node's default user agent is refused by at least one public X Layer RPC (scan of 2026-10-18). */
const USER_AGENT = "gatequest-pin-seeds/1 (read-only)";
const TX_HASH = /^0x[0-9a-fA-F]{64}$/;
const OUTCOME_LABEL = { pass: "PASS", fail: "FAIL", skipped: "SKIP" };
const SEEDED_KEYS = MISSIONS.flatMap((mission) =>
  mission.seeded === null ? [] : [mission.seeded.compositionKey],
);

const options = parseOptions();
const log = (message) =>
  (options.json ? console.error : console.log)(`[pin-seeds] ${message}`);

function parseOptions() {
  const args = process.argv.slice(2);
  // pnpm hands a "--" separator through to the script.
  if (args[0] === "--") args.shift();
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: {
        "processor-tx": { type: "string" },
        "tapeout-tx": { type: "string" },
        key: { type: "string" },
        cpu: { type: "string" },
        "dry-run": { type: "boolean", default: false },
        json: { type: "boolean", default: false },
      },
    }));
  } catch (error) {
    return usage(errorText(error));
  }
  const processorTx = values["processor-tx"];
  const tapeoutTx = values["tapeout-tx"];
  const dryRun = values["dry-run"];
  if ((processorTx === undefined) === (tapeoutTx === undefined)) {
    return usage("Give exactly one of --processor-tx and --tapeout-tx.");
  }
  const txHash = processorTx ?? tapeoutTx;
  if (!TX_HASH.test(txHash)) {
    return usage(`${txHash} is not a 32-byte 0x-prefixed transaction hash.`);
  }
  if (
    processorTx !== undefined &&
    (values.key !== undefined || values.cpu !== undefined)
  ) {
    return usage("--key and --cpu go with --tapeout-tx.");
  }
  if (values.key !== undefined && !SEEDED_KEYS.includes(values.key)) {
    return usage(
      `No mission seeds "${values.key}". The seeded keys are ${SEEDED_KEYS.join(", ")}.`,
    );
  }
  if (tapeoutTx !== undefined && values.key === undefined && !dryRun) {
    return usage("--tapeout-tx needs --key, except in a dry run.");
  }
  if (values.cpu !== undefined && !dryRun) {
    return usage(
      "--cpu only goes with --dry-run: a parent is pinned only from the seed host (the pinned GateQuest processor, or CPU #0 while there is none).",
    );
  }
  if (values.cpu !== undefined && !viem.isAddress(values.cpu)) {
    return usage(`${values.cpu} is not an address.`);
  }
  return {
    kind: processorTx === undefined ? "composition" : "processor",
    txHash,
    key: processorTx === undefined ? (values.key ?? null) : "processor",
    cpu: values.cpu === undefined ? null : viem.getAddress(values.cpu),
    dryRun,
    json: values.json,
  };
}

function usage(problem) {
  console.error(`[pin-seeds] ${problem}`);
  console.error(
    "[pin-seeds] usage: pin-seeds --processor-tx <hash> | --tapeout-tx <hash> --key <key> [--dry-run [--cpu <address>]] [--json]",
  );
  process.exit(2);
}

/**
 * The committed seeds file, held to its schema before anything is added to it. A run that cannot
 * start reads nothing and archives nothing.
 */
async function currentSeeds() {
  const text = await readFile(path.join(REPO_DIR, SEEDS_FILE), "utf8");
  const checked = gatequestSeedsSchema.safeParse(JSON.parse(text));
  if (!checked.success) {
    cannotStart(
      `${SEEDS_FILE} does not match gatequestSeedsSchema: ${issueList(checked.error)}`,
    );
  }
  return checked.data;
}

/**
 * Where a tape-out must come from: --cpu in a dry run, else the pinned GateQuest processor, else
 * CPU #0 (FALLBACK_SEED_HOST), which hosts the seeds while createCPU needs BEM GateQuest lacks.
 */
function targetProcessor(seeds) {
  return options.cpu ?? seeds.processor?.cpu ?? FALLBACK_SEED_HOST.cpu;
}

function cannotStart(problem) {
  console.error(`[pin-seeds] ${problem}`);
  process.exit(2);
}

function issueList(error) {
  return error.issues
    .map(
      (issue) => `${issue.path.join(".") || "(top level)"}: ${issue.message}`,
    )
    .join("; ");
}

/** The receipt and transaction as the node answered them, and the block the reads are pinned to. */
async function readMined(rpc, evidence) {
  const { result: receipt } = await rpc.call(
    "eth_getTransactionReceipt",
    [options.txHash],
    "receipt",
  );
  if (receipt === null) {
    throw new PinError(
      `X Layer has no receipt for ${options.txHash}: it is not mined yet, or it is not an X Layer transaction`,
    );
  }
  const { result: transaction } = await rpc.call(
    "eth_getTransactionByHash",
    [options.txHash],
    "transaction",
  );
  const pin = await pinBlock(rpc, {
    confirmations: CONFIRMATIONS,
    block: PIN_BLOCK,
  });
  evidence.pinnedBlock = {
    number: pin.number,
    hash: pin.hash,
    timestamp: pin.timestamp,
    headWhenPinned: pin.head,
  };
  log(`pinned block ${pin.number} (${pin.hash}, ${pin.timestamp})`);
  const minedIn = BigInt(receipt.blockNumber);
  if (minedIn > pin.number) {
    throw new PinError(
      `${options.txHash} was mined in block ${minedIn}, after the pinned block ${pin.number}. Run again once it is ${CONFIRMATIONS} blocks deep.`,
    );
  }
  return { receipt, transaction, pin };
}

/** Parsed for choosing what to read; checkProcessorCreation and checkComposition parse it again. */
function parsedReceipt(receipt) {
  try {
    return seedReceipts.parseReceipt(receipt);
  } catch (error) {
    if (!(error instanceof seedReceipts.RpcShapeError)) throw error;
    return null;
  }
}

// --------------------------------------------------------------------------- the processor

async function pinProcessor(rpc, evidence) {
  const { receipt, transaction, pin } = await readMined(rpc, evidence);
  const parsed = parsedReceipt(receipt);
  const events =
    parsed === null
      ? []
      : seedReceipts.cpuCreatedEvents(parsed, X_LAYER.factory);
  const [event] = events;
  const views =
    event !== undefined && events.length === 1
      ? await readProcessorViews(rpc, event, BigInt(parsed.blockNumber), pin)
      : null;
  const facts = {
    txHash: options.txHash,
    receipt,
    transaction,
    pinnedAtBlock: Number(pin.number),
    views,
  };
  return {
    pin,
    facts,
    verdict: checkProcessorCreation(facts),
  };
}

async function readProcessorViews(rpc, event, minedIn, pin) {
  const count = async (block, purpose) => {
    const [read] = await aggregate(
      rpc,
      X_LAYER.multicall3,
      block,
      [
        {
          label: "cpuCount",
          target: X_LAYER.factory,
          abi: factoryAbi,
          functionName: "cpuCount",
        },
      ],
      purpose,
    );
    return readValue(read);
  };
  const before = await count(minedIn - 1n, "factory.cpuCount() before it");
  const after = await count(minedIn, "factory.cpuCount() in its block");
  const added = [];
  for (let index = before; index < after; index += 1n) added.push(index);

  const reads = await aggregate(
    rpc,
    X_LAYER.multicall3,
    pin.number,
    [
      ...added.map((index) =>
        call(`cpuAt:${index}`, X_LAYER.factory, factoryAbi, "cpuAt", [index]),
      ),
      call("cpuAt:reference", X_LAYER.factory, factoryAbi, "cpuAt", [0n]),
      call("isCPU", X_LAYER.factory, factoryAbi, "isCPU", [event.circuits]),
      call("name", event.circuits, circuitsAbi, "name"),
      call("symbol", event.circuits, circuitsAbi, "symbol"),
      call("transistors", event.circuits, circuitsAbi, "transistors"),
      call("factory", event.circuits, processorWiringAbi, "factory"),
      call("circuits", event.transistors, processorWiringAbi, "circuits"),
      call("creator", event.transistors, transistorsAbi, "creator"),
      call("cpuName", event.transistors, transistorsAbi, "cpuName"),
      call("cpuSymbol", event.transistors, transistorsAbi, "cpuSymbol"),
      call("story", event.transistors, processorWiringAbi, "story"),
      call("supplyCap", event.transistors, transistorsAbi, "supplyCap"),
      call("minted", event.transistors, transistorsAbi, "minted"),
      call("mintPrice", event.transistors, transistorsAbi, "mintPrice"),
    ],
    "processor views",
  );
  const value = (label) =>
    readValue(reads.find((read) => read.label === label));
  const referenceCpu = value("cpuAt:reference");
  const [referenceTransistors] = await aggregate(
    rpc,
    X_LAYER.multicall3,
    pin.number,
    [call("transistors", referenceCpu, circuitsAbi, "transistors")],
    "CPU #0's transistors contract",
  );
  const reference = readValue(referenceTransistors);
  return {
    cpuCountBefore: Number(before),
    cpuCountAfter: Number(after),
    cpuAt: added.map((index) => ({
      index: Number(index),
      circuits: value(`cpuAt:${index}`),
    })),
    isCpu: value("isCPU"),
    circuits: {
      name: value("name"),
      symbol: value("symbol"),
      transistors: value("transistors"),
      factory: value("factory"),
      codeHash: await codeHash(rpc, event.circuits, pin.number),
    },
    transistors: {
      circuits: value("circuits"),
      creator: value("creator"),
      cpuName: value("cpuName"),
      cpuSymbol: value("cpuSymbol"),
      story: value("story"),
      supplyCap: value("supplyCap").toString(),
      minted: value("minted").toString(),
      mintPrice: value("mintPrice").toString(),
      codeHash: await codeHash(rpc, event.transistors, pin.number),
    },
    reference: {
      cpu: referenceCpu,
      transistors: reference,
      codeHash: await codeHash(rpc, reference, pin.number),
    },
  };
}

async function codeHash(rpc, address, block) {
  const { result } = await rpc.call(
    "eth_getCode",
    [address, viem.toHex(block)],
    `code of ${address}`,
  );
  return viem.keccak256(result);
}

// ------------------------------------------------------------------------ a seeded parent

async function pinComposition(rpc, evidence, processor) {
  const { receipt, transaction, pin } = await readMined(rpc, evidence);
  const parsed = parsedReceipt(receipt);
  const events =
    parsed === null ? [] : seedReceipts.tapedOutEvents(parsed, processor);
  const [event] = events;
  const views =
    event !== undefined && events.length === 1
      ? await readCompositionViews(rpc, processor, event.circuitId, pin)
      : null;
  const facts = {
    txHash: options.txHash,
    receipt,
    transaction,
    processor,
    pinnedAtBlock: Number(pin.number),
    views,
  };
  return {
    pin,
    facts,
    verdict: checkComposition(facts, options.key),
  };
}

async function readCompositionViews(rpc, processor, circuitId, pin) {
  const reads = await aggregate(
    rpc,
    X_LAYER.multicall3,
    pin.number,
    [
      call("isCPU", X_LAYER.factory, factoryAbi, "isCPU", [processor]),
      call("circuitInfo", processor, circuitsAbi, "circuitInfo", [circuitId]),
      call("netlist", processor, circuitsAbi, "netlist", [circuitId]),
      call("ownerOf", processor, circuitsAbi, "ownerOf", [circuitId]),
    ],
    `circuit #${circuitId} on the processor`,
  );
  const value = (label) =>
    readValue(reads.find((read) => read.label === label));
  const [nIn, nOut, nState, gateCount] = value("circuitInfo");
  const info = { nIn, nOut, nState, gateCount };
  const netlist = value("netlist");
  const elements = decodedElements(netlist, nIn);
  return {
    processorIsCpu: value("isCPU"),
    processorCodeHash: await codeHash(rpc, processor, pin.number),
    circuitId: circuitId.toString(),
    info,
    netlist,
    owner: value("ownerOf"),
    children:
      elements === null ? [] : await readChildren(rpc, elements, pin.number),
    evalRows:
      elements !== null && nState === 0 && nIn <= 8
        ? await evalRows(rpc, processor, circuitId, info, pin.number)
        : [],
  };
}

function call(label, target, abi, functionName, args) {
  return { label, target, abi, functionName, args };
}

function decodedElements(netlist, nIn) {
  try {
    return tapeout.decodeNetlist(viem.hexToBytes(netlist), nIn);
  } catch (error) {
    if (!(error instanceof tapeout.NetlistError || error instanceof RangeError))
      throw error;
    log(`netlist does not decode: ${error.message}`);
    return null;
  }
}

/** Every distinct REF target's registration, circuitInfo and netlist, null where a read failed. */
async function readChildren(rpc, elements, block) {
  const targets = new Map();
  for (const element of elements) {
    if (element.op !== "REF") continue;
    const key = `${element.cpu.toLowerCase()}#${element.id}`;
    if (!targets.has(key)) targets.set(key, element);
  }
  if (targets.size === 0) return [];
  const children = [...targets.values()];
  const reads = await aggregate(
    rpc,
    X_LAYER.multicall3,
    block,
    children.flatMap((child, index) => [
      call(`isCPU:${index}`, X_LAYER.factory, factoryAbi, "isCPU", [child.cpu]),
      call(`circuitInfo:${index}`, child.cpu, circuitsAbi, "circuitInfo", [
        child.id,
      ]),
      call(`netlist:${index}`, child.cpu, circuitsAbi, "netlist", [child.id]),
    ]),
    "REF targets",
  );
  const answered = (label) =>
    reads.find((read) => read.label === label)?.value ?? null;
  return children.map((child, index) => {
    const info = answered(`circuitInfo:${index}`);
    return {
      cpu: viem.getAddress(child.cpu),
      circuitId: child.id.toString(),
      isCpu: answered(`isCPU:${index}`) === true,
      info:
        info === null
          ? null
          : {
              nIn: info[0],
              nOut: info[1],
              nState: info[2],
              gateCount: info[3],
            },
      netlist: answered(`netlist:${index}`),
    };
  });
}

/** eval(id, row) for every input row, bundled with the block number so all ran at the pin. */
async function evalRows(rpc, processor, circuitId, info, block) {
  const rows = Array.from({ length: 2 ** info.nIn }, (_, index) =>
    tapeout.indexToBits(index, info.nIn),
  );
  const reads = await aggregate(
    rpc,
    X_LAYER.multicall3,
    block,
    rows.map((inputs, index) =>
      call(`eval:${index}`, processor, circuitsAbi, "eval", [
        circuitId,
        tapeout.packBits(inputs),
      ]),
    ),
    "eval on every input row",
  );
  const outputBytes = Math.ceil(info.nOut / 8);
  return reads.map((read, index) => {
    const packed = readValue(read);
    if ((packed.length - 2) / 2 !== outputBytes) {
      throw new PinError(
        `eval row ${index} returned ${packed}, not ${outputBytes} packed output byte(s) (TAP-02 §5)`,
      );
    }
    return tapeout.unpackBits(packed, info.nOut);
  });
}

// ------------------------------------------------------------------------------- the run

/** The seeds file with the new entry in place, or why it cannot take it. */
function nextSeeds(seeds, entry) {
  if (options.kind === "processor") {
    const elsewhere = seeds.compositions.filter(
      (composition) =>
        composition.cpu.toLowerCase() !== entry.cpu.toLowerCase(),
    );
    if (elsewhere.length > 0) {
      throw new PinError(
        `the seeded parents live on ${elsewhere[0].cpu}, so a processor at ${entry.cpu} cannot become their host while they are pinned`,
      );
    }
    return { ...seeds, processor: entry };
  }
  const order = (key) => SEEDED_KEYS.indexOf(key);
  return {
    ...seeds,
    compositions: [
      ...seeds.compositions.filter(
        (composition) => composition.key !== entry.key,
      ),
      entry,
    ].sort((a, b) => order(a.key) - order(b.key)),
  };
}

function report(verdict) {
  for (const check of verdict.checks) {
    log(`${OUTCOME_LABEL[check.outcome]} ${check.id}: ${check.detail}`);
  }
  for (const note of verdict.notes) log(`note: ${note}`);
}

async function main() {
  const startedAt = new Date().toISOString();
  const rpc = new RpcClient({
    urls: [...new Set([PRIMARY_RPC, FALLBACK_RPC])],
    chainId: X_LAYER.chainId,
    userAgent: USER_AGENT,
    log,
  });
  const evidence = {
    format: "gatequest-chain-evidence/1",
    subject:
      options.kind === "processor"
        ? "The GateQuest processor of @gatequest/content"
        : `The seeded parent "${options.key ?? "(dry run without --key)"}" of @gatequest/content`,
    script: SCRIPT_FILE,
    command: `pnpm --filter @gatequest/content pin-seeds ${process.argv.slice(2).join(" ")}`,
    readOnly:
      "Only eth_chainId, eth_blockNumber, eth_getBlockByNumber, eth_getTransactionReceipt, eth_getTransactionByHash, eth_getCode and eth_call were sent. No transaction was signed or broadcast.",
    startedAt,
    completedAt: null,
    outcome: "running",
    problems: [],
    environment: {
      PIN_BLOCK: PIN_BLOCK ?? null,
      XLAYER_RPC: process.env.XLAYER_RPC ?? null,
      XLAYER_FALLBACK_RPC: process.env.XLAYER_FALLBACK_RPC ?? null,
    },
    chainId: X_LAYER.chainId,
    rpc: { primary: PRIMARY_RPC, fallback: FALLBACK_RPC, used: [] },
    contracts: { factory: X_LAYER.factory, multicall3: X_LAYER.multicall3 },
    txHash: options.txHash,
    pinnedBlock: null,
    facts: null,
    checks: [],
    notes: [],
    entry: null,
    requests: [],
  };

  const seeds = await currentSeeds();
  const processor =
    options.kind === "composition" ? targetProcessor(seeds) : null;
  let next;
  try {
    const run =
      processor === null
        ? await pinProcessor(rpc, evidence)
        : await pinComposition(rpc, evidence, processor);
    const { pin, facts, verdict } = run;
    Object.assign(evidence, {
      facts,
      checks: verdict.checks,
      notes: verdict.notes,
      entry: verdict.entry,
    });
    report(verdict);
    const failed = verdict.checks.filter((check) => check.outcome !== "pass");
    if (verdict.entry === null) {
      evidence.problems.push(
        ...failed.map((check) => `${check.id}: ${check.detail}`),
      );
    } else {
      next = nextSeeds(seeds, verdict.entry);
      const checked = gatequestSeedsSchema.safeParse(next);
      if (!checked.success) {
        evidence.problems.push(
          `the seeds file would not match gatequestSeedsSchema: ${issueList(checked.error)}`,
        );
      }
      const reread = await readBlock(rpc, pin.number, "pinned block re-read");
      evidence.pinnedBlock.hashReread = reread.hash;
      evidence.pinnedBlock.hashStable = reread.hash === pin.hash;
      if (reread.hash !== pin.hash) {
        evidence.problems.push(
          `the pinned block's hash changed from ${pin.hash} to ${reread.hash} during the run`,
        );
      }
    }
  } catch (error) {
    evidence.problems.push(`run stopped: ${errorText(error)}`);
  }
  evidence.completedAt = new Date().toISOString();
  evidence.rpc.used = rpc.urlsUsed();
  evidence.requests = rpc.requests;
  const ok = evidence.problems.length === 0 && evidence.entry !== null;
  evidence.outcome = ok ? "ok" : "failed";

  if (options.json) {
    process.stdout.write(
      evidenceJson({
        facts: evidence.facts,
        checks: evidence.checks,
        notes: evidence.notes,
        entry: evidence.entry,
        problems: evidence.problems,
      }),
    );
  } else if (evidence.entry !== null) {
    log(`entry:\n${formatJson(evidence.entry).trimEnd()}`);
  }

  if (options.dryRun) {
    for (const problem of evidence.problems) log(`refused: ${problem}`);
    log(
      `dry run: ${ok ? "every check passed" : "it would refuse"}; nothing was written. ${rpc.requests.length} requests.`,
    );
    process.exitCode = ok ? 0 : 1;
    return;
  }
  if (!ok) {
    const stamp = evidence.completedAt.replace(/[:.]/g, "-");
    const file = await writeRepoFile(
      `evidence/chain/seed-${options.key}-failed-${stamp}.json`,
      evidenceJson(evidence),
    );
    for (const problem of evidence.problems) {
      console.error(`[pin-seeds] ${problem}`);
    }
    console.error(
      `[pin-seeds] REFUSED; ${SEEDS_FILE} was not changed. Evidence: ${file}`,
    );
    process.exitCode = 1;
    return;
  }
  const evidenceFile = `evidence/chain/seed-${options.key}.json`;
  await writeRepoFile(SEEDS_FILE, formatJson(next));
  await writeRepoFile(evidenceFile, evidenceJson(evidence));
  log(
    `wrote ${options.key} pinned at block ${evidence.pinnedBlock.number} to ${SEEDS_FILE}; ${rpc.requests.length} requests, evidence in ${evidenceFile}`,
  );
}

await main();
