/**
 * pin-modules.mjs: pins the curated module registry of @gatequest/content to one X Layer block.
 *
 * USAGE
 *   pnpm --filter @gatequest/content pin
 *
 *   PIN_BLOCK=<n>              repeat a snapshot at block n (both default RPCs serve archive state)
 *   XLAYER_RPC=<url>           primary endpoint (default https://rpc.xlayer.tech)
 *   XLAYER_FALLBACK_RPC=<url>  used for a request the primary keeps failing (default https://xlayerrpc.okx.com)
 *
 * READ-ONLY
 *   Sends only eth_chainId, eth_blockNumber, eth_getBlockByNumber, eth_getCode, eth_call and
 *   eth_getLogs. It never signs or broadcasts a transaction and holds no key.
 *
 * WHAT IT DOES
 *   1. Pins head - 10 (or PIN_BLOCK) and reads that block's hash and timestamp.
 *   2. At the pinned block, bundled through Multicall3 aggregate3: each processor's name(),
 *      nextId() and factory.isCPU(); each circuit's circuitInfo, netlist and ownerOf; factory.cpuAt(i)
 *      for every processor index; then eval(id, inputs) for all 2^nIn input rows of every circuit.
 *      Multicall3.getBlockNumber() rides in every bundle to prove the node ran it at the pin.
 *   3. Checks each circuit with @gatequest/tapeout: the netlist decodes, checkNetlist finds no
 *      issue (REF children resolved from this same set), circuitStats equals circuitInfo, and the
 *      local TAP-02 truthTable equals the chain's eval rows. The rows must show the expected function.
 *   4. Reads each circuit's TapedOut log for its author, at the block an earlier scan named, or else
 *      by bisecting nextId() on archive state down to a <= 100-block window and reading one
 *      eth_getLogs there. When no log is located the author stays null; an owner is never
 *      promoted to author.
 *   5. Re-reads the pinned block hash and checks the registry with curatedRegistrySchema, then writes
 *      src/modules.generated.json and evidence/chain/curated-modules.json (every request with its
 *      calldata and raw result).
 *   A failed check writes evidence/chain/curated-modules-failed-<time>.json instead, exits 1 and
 *   leaves the registry untouched.
 */
import {
  aggregate,
  errorText,
  evidenceJson,
  formatJson,
  pinBlock,
  RpcClient,
  readBlock,
  readValue,
  viem,
  writeRepoFile,
} from "./chain-rpc.mjs";
import { registerWorkspaceTypeScript } from "./workspace-typescript.mjs";

registerWorkspaceTypeScript();

const tapeout = await import("@gatequest/tapeout");
const { curatedRegistrySchema } = await import("../src/modules-schema.ts");

const { X_LAYER, circuitsAbi, factoryAbi } = tapeout;

/**
 * The curated set. Keys, labels and categories are editorial; everything else in the registry is
 * read from X Layer by this script.
 *
 * `function` is what the chain truth table must show, or the run fails.
 * `tapedOutAt` is the block where the 2026-10-18 catalog scan (scripts/chain-spike/scan-catalog.mjs)
 * found the circuit's TapedOut log. It only says where to look: the log is read again here and the
 * registry records what the chain returns. null means there was no earlier lookup, so this script
 * bisects for the block itself.
 */
const CURATED = [
  {
    key: "and-gatesmith-1",
    label: "AND",
    category: "two-input",
    function: "AND",
    cpu: "0x40dd85697dfBBa97887c6dD058d2396eDd83e826",
    id: 1n,
    tapedOutAt: 71_498_698n,
  },
  {
    key: "and-policy-1",
    label: "AND",
    category: "two-input",
    function: "AND",
    cpu: "0x6F74553bAe997e896AD76BaC27401602A01790E8",
    id: 1n,
    tapedOutAt: 71_932_763n,
  },
  {
    key: "and-cerebr-1",
    label: "AND",
    category: "two-input",
    function: "AND",
    cpu: "0xB04EB79D1A5EECaabAAfF7B77d7c27578EE693FF",
    id: 1n,
    tapedOutAt: 72_461_505n,
  },
  {
    key: "or-cerebr-2",
    label: "OR",
    category: "two-input",
    function: "OR",
    cpu: "0xB04EB79D1A5EECaabAAfF7B77d7c27578EE693FF",
    id: 2n,
    tapedOutAt: null,
  },
  {
    key: "xor-tapeout-1",
    label: "XOR",
    category: "two-input",
    function: "XOR",
    cpu: "0x839bdD6fa7A66416A609A735e11DE5411B98574e",
    id: 1n,
    tapedOutAt: 71_026_051n,
  },
  {
    key: "xor-fab-53",
    label: "XOR",
    category: "two-input",
    function: "XOR",
    cpu: "0x87BFCa3494Aa228fF589ab9B642143A5e8c8F9a6",
    id: 53n,
    tapedOutAt: 73_045_265n,
  },
  // The smallest verified half adder in the catalog (5 NANDs). Many processors hold the same
  // netlist; the tie goes to the lowest processor index, then the lowest circuit id.
  {
    key: "half-adder-39-2",
    label: "Half adder",
    category: "community",
    function: "HALF_ADDER",
    cpu: "0xCa6Fa40e0b548aBa9132F3f5050eE4C4c5eB7340",
    id: 2n,
    tapedOutAt: null,
  },
  {
    key: "trace-243-1",
    label: "TRACE logic",
    category: "community",
    function: "OTHER",
    cpu: "0x7761cE17a2e75C6910f1D5a77E6F66CD9Ca1274a",
    id: 1n,
    tapedOutAt: 71_630_664n,
  },
  {
    key: "trace-243-2",
    label: "TRACE parent",
    category: "composed",
    function: "COMPOSED",
    cpu: "0x7761cE17a2e75C6910f1D5a77E6F66CD9Ca1274a",
    id: 2n,
    tapedOutAt: 72_687_060n,
  },
].map((entry) => ({ ...entry, cpu: viem.getAddress(entry.cpu) }));

const SCRIPT_FILE = "packages/content/scripts/pin-modules.mjs";
const REGISTRY_FILE = "packages/content/src/modules.generated.json";
const EVIDENCE_FILE = "evidence/chain/curated-modules.json";
const COMMAND = "pnpm --filter @gatequest/content pin";

const PRIMARY_RPC = process.env.XLAYER_RPC ?? X_LAYER.rpcUrls[0];
const FALLBACK_RPC =
  process.env.XLAYER_FALLBACK_RPC ?? "https://xlayerrpc.okx.com";
const PIN_BLOCK = process.env.PIN_BLOCK;

/** Keeps the snapshot a few blocks behind the tip. */
const CONFIRMATIONS = 10n;
/** Node's default user agent is refused by at least one public X Layer RPC (scan of 2026-10-18). */
const USER_AGENT = "gatequest-pin-modules/1 (read-only)";
/** eth_getLogs block-range cap of rpc.xlayer.tech and xlayerrpc.okx.com (measured 2026-10-18). */
const LOG_WINDOW = 100n;
const CPU_AT_BATCH = 200;
/** First block with code at the factory; verified with eth_getCode before it bounds a bisection. */
const FACTORY_DEPLOY_BLOCK = 70_995_047n;

const TWO_INPUT_FUNCTIONS = {
  "0001": "AND",
  "0111": "OR",
  "0110": "XOR",
  1110: "NAND",
  1000: "NOR",
  1001: "XNOR",
};

const log = (message) => console.log(`[pin] ${message}`);
const refKey = (cpu, id) => `${cpu.toLowerCase()}#${id}`;

/** Processor names, ids, registration, and every curated circuit's views, in one bundle. */
async function readViews(rpc, block) {
  const cpus = [...new Set(CURATED.map((entry) => entry.cpu))];
  const calls = [
    {
      label: "cpuCount",
      target: X_LAYER.factory,
      abi: factoryAbi,
      functionName: "cpuCount",
    },
    ...cpus.flatMap((cpu) => [
      {
        label: `name:${cpu}`,
        target: cpu,
        abi: circuitsAbi,
        functionName: "name",
      },
      {
        label: `nextId:${cpu}`,
        target: cpu,
        abi: circuitsAbi,
        functionName: "nextId",
      },
      {
        label: `isCPU:${cpu}`,
        target: X_LAYER.factory,
        abi: factoryAbi,
        functionName: "isCPU",
        args: [cpu],
      },
    ]),
    ...CURATED.flatMap((entry) =>
      ["circuitInfo", "netlist", "ownerOf"].map((functionName) => ({
        label: `${functionName}:${entry.key}`,
        target: entry.cpu,
        abi: circuitsAbi,
        functionName,
        args: [entry.id],
      })),
    ),
  ];
  const reads = await aggregate(
    rpc,
    X_LAYER.multicall3,
    block,
    calls,
    "processor and circuit views",
  );
  return new Map(reads.map((read) => [read.label, read]));
}

/** factory.cpuAt(i) for every index, so each processor's index comes from the chain. */
async function readProcessorIndexes(rpc, block, cpuCount) {
  const reads = [];
  for (let start = 0n; start < cpuCount; start += BigInt(CPU_AT_BATCH)) {
    const end =
      start + BigInt(CPU_AT_BATCH) < cpuCount
        ? start + BigInt(CPU_AT_BATCH)
        : cpuCount;
    const calls = [];
    for (let i = start; i < end; i += 1n) {
      calls.push({
        label: `cpuAt:${i}`,
        target: X_LAYER.factory,
        abi: factoryAbi,
        functionName: "cpuAt",
        args: [i],
      });
    }
    reads.push(
      ...(await aggregate(
        rpc,
        X_LAYER.multicall3,
        block,
        calls,
        `factory.cpuAt(${start}..${end - 1n})`,
      )),
    );
  }
  const indexOf = new Map();
  reads.forEach((read, i) => {
    indexOf.set(readValue(read).toLowerCase(), { index: i, read });
  });
  return indexOf;
}

/** eval(id, inputs) on every input row of every circuit, in one bundle. */
async function readEvalRows(rpc, block, circuits) {
  const calls = circuits.flatMap(({ entry, info }) =>
    Array.from({ length: 2 ** info.nIn }, (_, index) => {
      const inputs = tapeout.indexToBits(index, info.nIn);
      return {
        label: `eval:${entry.key}:${index}`,
        target: entry.cpu,
        abi: circuitsAbi,
        functionName: "eval",
        args: [entry.id, tapeout.packBits(inputs)],
        row: { index, inputs },
      };
    }),
  );
  const reads = await aggregate(
    rpc,
    X_LAYER.multicall3,
    block,
    calls,
    "eval on every input row",
  );
  return reads.map((read, i) => ({
    ...calls[i].row,
    key: calls[i].label.split(":")[1],
    read,
  }));
}

function classify(nIn, nOut, table, hasRef) {
  const column = (k) => table.map((row) => row[k]).join("");
  if (nIn === 2 && nOut === 1 && TWO_INPUT_FUNCTIONS[column(0)]) {
    return TWO_INPUT_FUNCTIONS[column(0)];
  }
  if (nIn === 1 && nOut === 1 && column(0) === "10") return "NOT";
  if (nIn === 2 && nOut === 2 && column(0) === "0110" && column(1) === "0001") {
    return "HALF_ADDER";
  }
  return hasRef ? "COMPOSED" : "OTHER";
}

function pinNames(fn, nIn, nOut) {
  if (fn === "HALF_ADDER") {
    return { inputNames: ["A", "B"], outputNames: ["Sum", "Carry"] };
  }
  if (fn === "NOT") return { inputNames: ["A"], outputNames: ["Y"] };
  if (Object.values(TWO_INPUT_FUNCTIONS).includes(fn)) {
    return { inputNames: ["A", "B"], outputNames: ["Y"] };
  }
  return {
    inputNames: Array.from({ length: nIn }, (_, i) => `In ${i}`),
    outputNames: Array.from({ length: nOut }, (_, i) => `Out ${i}`),
  };
}

function sameRows(a, b) {
  return (
    a.length === b.length &&
    a.every(
      (row, i) =>
        row.length === b[i].length && row.every((bit, j) => bit === b[i][j]),
    )
  );
}

/** The circuit's TapedOut log inside [fromBlock, toBlock], or why it was not found. */
async function tapedOutLog(rpc, entry, info, fromBlock, toBlock, pin) {
  const filter = {
    address: entry.cpu,
    topics: withoutTrailingNulls(
      viem.encodeEventTopics({
        abi: circuitsAbi,
        eventName: "TapedOut",
        args: { circuitId: entry.id },
      }),
    ),
    fromBlock: viem.toHex(fromBlock),
    toBlock: viem.toHex(toBlock),
  };
  const { result, seq } = await rpc.call(
    "eth_getLogs",
    [filter],
    `TapedOut log of ${entry.key}`,
  );
  const lookup = { request: seq, filter, logs: result };
  const live = result.filter((item) => item.removed !== true);
  if (live.length !== 1) {
    return {
      lookup,
      problem: `${live.length} TapedOut logs in blocks ${fromBlock}..${toBlock}`,
    };
  }
  const [item] = live;
  const { args } = viem.decodeEventLog({
    abi: circuitsAbi,
    data: item.data,
    topics: item.topics,
  });
  const block = BigInt(item.blockNumber);
  const mismatch = [
    item.address.toLowerCase() === entry.cpu.toLowerCase() ? null : "emitter",
    args.circuitId === entry.id ? null : "circuitId",
    args.gateCount === info.gateCount ? null : "gateCount",
    args.nState === info.nState ? null : "nState",
    block <= pin ? null : "block after the pin",
  ].filter((field) => field !== null);
  if (mismatch.length > 0) {
    return {
      lookup,
      problem: `TapedOut log disagrees on ${mismatch.join(", ")}`,
    };
  }
  return {
    lookup,
    author: {
      address: viem.getAddress(args.author),
      tapeoutBlock: Number(block),
      tapeoutTx: item.transactionHash,
    },
  };
}

function withoutTrailingNulls(topics) {
  const trimmed = [...topics];
  while (trimmed.length > 0 && trimmed.at(-1) === null) trimmed.pop();
  return trimmed;
}

/**
 * Ids are assigned in order, so a circuit was taped out in the first block where its processor's
 * nextId() reached its id. Bisects that block on archive state down to a LOG_WINDOW-block window.
 */
async function bisectTapeoutWindow(rpc, entry, lowerBound, pin) {
  let lo = lowerBound;
  let hi = pin;
  const probes = [];
  while (hi - lo > LOG_WINDOW) {
    const mid = (lo + hi) / 2n;
    const data = viem.encodeFunctionData({
      abi: circuitsAbi,
      functionName: "nextId",
    });
    const { result, seq } = await rpc.call(
      "eth_call",
      [{ to: entry.cpu, data }, viem.toHex(mid)],
      `nextId bisection for ${entry.key}`,
    );
    // No code at that block yet answers with no data: the processor had no circuits.
    const nextId =
      result === "0x"
        ? 0n
        : viem.decodeFunctionResult({
            abi: circuitsAbi,
            functionName: "nextId",
            data: result,
          });
    probes.push({ request: seq, block: mid, nextId });
    if (nextId >= entry.id) hi = mid;
    else lo = mid;
  }
  return { fromBlock: lo + 1n, toBlock: hi, probes };
}

async function factoryDeployBlock(rpc) {
  const code = async (block) =>
    (
      await rpc.call(
        "eth_getCode",
        [X_LAYER.factory, viem.toHex(block)],
        "factory deploy block check",
      )
    ).result;
  const before = await code(FACTORY_DEPLOY_BLOCK - 1n);
  const at = await code(FACTORY_DEPLOY_BLOCK);
  return {
    block: FACTORY_DEPLOY_BLOCK,
    verified: before === "0x" && at !== "0x",
    codeBytesBefore: (before.length - 2) / 2,
    codeBytesAt: (at.length - 2) / 2,
  };
}

async function locateAuthor(rpc, circuit, deploy, pin) {
  const { entry, info } = circuit;
  const attempts = [];
  if (entry.tapedOutAt !== null) {
    const found = await tapedOutLog(
      rpc,
      entry,
      info,
      entry.tapedOutAt,
      entry.tapedOutAt,
      pin,
    );
    attempts.push({
      method: "TapedOut log at the block named by the 2026-10-18 catalog scan",
      ...found,
    });
    if (found.author) return { author: found.author, attempts };
  }
  if (!deploy.verified) {
    attempts.push({
      method: "nextId() bisection",
      problem:
        "the factory deploy block could not be verified, so there is no safe lower bound",
    });
    return { author: null, attempts };
  }
  const window = await bisectTapeoutWindow(rpc, entry, deploy.block - 1n, pin);
  const found = await tapedOutLog(
    rpc,
    entry,
    info,
    window.fromBlock,
    window.toBlock,
    pin,
  );
  attempts.push({
    method: "nextId() bisection, then one eth_getLogs",
    probes: window.probes,
    ...found,
  });
  return { author: found.author ?? null, attempts };
}

function decodeCircuit(entry, views) {
  const [nIn, nOut, nState, gateCount] = readValue(
    views.get(`circuitInfo:${entry.key}`),
  );
  const netlist = readValue(views.get(`netlist:${entry.key}`));
  return {
    entry,
    info: { nIn, nOut, nState, gateCount },
    netlist,
    elements: tapeout.decodeNetlist(viem.hexToBytes(netlist), nIn),
    owner: readValue(views.get(`ownerOf:${entry.key}`)),
  };
}

/** Distinct REF targets in the order they first appear. */
function refsOf(elements) {
  const refs = [];
  for (const element of elements) {
    if (element.op !== "REF") continue;
    const key = refKey(element.cpu, element.id);
    if (refs.some((ref) => refKey(ref.cpu, ref.circuitId) === key)) continue;
    refs.push({
      cpu: viem.getAddress(element.cpu),
      circuitId: String(element.id),
    });
  }
  return refs;
}

function evaluateLocally(netlist, resolve) {
  try {
    return {
      stats: tapeout.circuitStats(netlist, resolve),
      table: tapeout.truthTable(netlist, resolve),
      error: null,
    };
  } catch (error) {
    return { stats: null, table: null, error: errorText(error) };
  }
}

/**
 * Checks one circuit's chain reads against each other and against the local TAP-02 evaluator.
 * Returns its registry entry and evidence; the author is filled in once its log is read.
 */
function checkCircuit(
  circuit,
  { pin, views, indexes, rows, resolve, curated },
) {
  const { entry, info, netlist, elements, owner } = circuit;
  const problems = [];
  const fail = (message) => problems.push(`${entry.key}: ${message}`);

  const index = indexes.get(entry.cpu.toLowerCase());
  const nextId = readValue(views.get(`nextId:${entry.cpu}`));
  if (!readValue(views.get(`isCPU:${entry.cpu}`))) {
    fail("the factory does not list its processor (isCPU is false)");
  }
  if (index === undefined) fail("its processor is missing from factory.cpuAt");
  if (nextId < entry.id) fail(`nextId() is ${nextId}, below the circuit id`);
  if (info.nState !== 0) {
    fail(`nState is ${info.nState}; eval only answers circuits without state`);
  }
  const keyIds = /-(\d+)-(\d+)$/.exec(entry.key);
  if (
    keyIds &&
    index &&
    (Number(keyIds[1]) !== index.index || BigInt(keyIds[2]) !== entry.id)
  ) {
    fail(
      `the key names processor ${keyIds[1]} #${keyIds[2]}, but the chain says ${index.index} #${entry.id}`,
    );
  }

  const evalRows = rows.filter((row) => row.key === entry.key);
  const packedOutputs = evalRows.map(({ read }) => readValue(read));
  const outputBytes = Math.ceil(info.nOut / 8);
  if (packedOutputs.some((packed) => (packed.length - 2) / 2 !== outputBytes)) {
    fail(`an eval row is not ${outputBytes} packed output byte(s) (TAP-02 §5)`);
  }
  const chainTable = packedOutputs.map((packed) =>
    tapeout.unpackBits(packed, info.nOut),
  );

  const refs = refsOf(elements);
  for (const ref of refs) {
    if (!curated.has(refKey(ref.cpu, ref.circuitId))) {
      fail(
        `REF target ${ref.cpu} #${ref.circuitId} is not curated; curate it too`,
      );
    }
  }
  const shape = { nIn: info.nIn, nOut: info.nOut, elements };
  const issues = tapeout.checkNetlist(shape, resolve);
  if (issues.length > 0) {
    fail(`checkNetlist: ${issues.map((issue) => issue.code).join(", ")}`);
  }
  const local = evaluateLocally(shape, resolve);
  if (local.error !== null) fail(`local evaluation failed: ${local.error}`);
  if (
    local.stats !== null &&
    (local.stats.nState !== info.nState ||
      local.stats.gateCount !== info.gateCount)
  ) {
    fail(
      `circuitStats ${JSON.stringify(local.stats)} differs from circuitInfo`,
    );
  }
  const tablesAgree = local.table !== null && sameRows(local.table, chainTable);
  if (!tablesAgree) {
    fail("the local TAP-02 truth table differs from the chain's eval rows");
  }
  const fn = classify(info.nIn, info.nOut, chainTable, refs.length > 0);
  if (fn !== entry.function) {
    fail(`the chain truth table shows ${fn}, not ${entry.function}`);
  }

  return {
    problems,
    summary: `${fn}, ${info.gateCount} gates, rows ${tablesAgree ? "agree" : "DIFFER"}`,
    record: {
      key: entry.key,
      label: entry.label,
      function: fn,
      category: entry.category,
      chainId: X_LAYER.chainId,
      cpu: entry.cpu,
      cpuIndex: index?.index ?? -1,
      cpuName: readValue(views.get(`name:${entry.cpu}`)),
      circuitId: String(entry.id),
      nIn: info.nIn,
      nOut: info.nOut,
      nState: info.nState,
      gateCount: info.gateCount,
      ...pinNames(fn, info.nIn, info.nOut),
      truthTable: chainTable,
      netlist,
      author: null,
      currentOwner: owner,
      pinnedAtBlock: Number(pin.number),
      pinnedOn: pin.timestamp.slice(0, 10),
      refs,
    },
    evidence: {
      key: entry.key,
      cpu: entry.cpu,
      circuitId: String(entry.id),
      reads: [
        views.get(`name:${entry.cpu}`),
        views.get(`nextId:${entry.cpu}`),
        views.get(`isCPU:${entry.cpu}`),
        index?.read,
        views.get(`circuitInfo:${entry.key}`),
        views.get(`netlist:${entry.key}`),
        views.get(`ownerOf:${entry.key}`),
      ].filter((read) => read !== undefined),
      evalRows: evalRows.map(({ index: row, inputs, read }) => ({
        index: row,
        inputs,
        packedInput: tapeout.packBits(inputs),
        request: read.request,
        calldata: read.calldata,
        success: read.success,
        returnData: read.returnData,
        packedOutput: read.value,
        outputs: tapeout.unpackBits(read.value, info.nOut),
      })),
      local: {
        checkNetlist: issues,
        circuitStats: local.stats,
        truthTable: local.table,
        truthTableMatchesChain: tablesAgree,
        function: fn,
      },
      author: null,
    },
  };
}

async function run(rpc, evidence) {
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

  const views = await readViews(rpc, pin.number);
  const cpuCount = readValue(views.get("cpuCount"));
  const indexes = await readProcessorIndexes(rpc, pin.number, cpuCount);
  const circuits = CURATED.map((entry) => decodeCircuit(entry, views));
  const rows = await readEvalRows(rpc, pin.number, circuits);
  const resolved = new Map(
    circuits.map(({ entry, info, elements }) => [
      refKey(entry.cpu, entry.id),
      { nIn: info.nIn, nOut: info.nOut, nState: info.nState, elements },
    ]),
  );
  const context = {
    pin,
    views,
    indexes,
    rows,
    resolve: (ref) => resolved.get(refKey(ref.cpu, ref.id)),
    curated: new Set(resolved.keys()),
  };
  const deploy = await factoryDeployBlock(rpc);
  evidence.factory = {
    address: X_LAYER.factory,
    cpuCount,
    deployBlock: deploy,
  };

  const modules = [];
  for (const circuit of circuits) {
    const checked = checkCircuit(circuit, context);
    const { author, attempts } = await locateAuthor(
      rpc,
      circuit,
      deploy,
      pin.number,
    );
    checked.record.author = author;
    checked.evidence.author = { found: author !== null, attempts };
    evidence.problems.push(...checked.problems);
    modules.push(checked);
    log(
      `${circuit.entry.key}: ${checked.summary}, author ${author ? author.address : "not located"}`,
    );
  }

  const reread = await readBlock(rpc, pin.number, "pinned block hash re-read");
  evidence.pinnedBlock.hashReread = reread.hash;
  evidence.pinnedBlock.hashStable = reread.hash === pin.hash;
  if (reread.hash !== pin.hash) {
    evidence.problems.push(
      `the pinned block hash changed from ${pin.hash} to ${reread.hash} during the run`,
    );
  }
  evidence.modules = modules.map((module) => module.evidence);

  const registry = {
    format: "gatequest-curated-modules/1",
    generatedBy: SCRIPT_FILE,
    statement: `Read from X Layer mainnet (chain ${X_LAYER.chainId}) at block ${pin.number} by ${SCRIPT_FILE}. Truth tables are eval() results for every input row and matched the local TAP-02 evaluator. The netlist, circuitInfo, cpuName and currentOwner fields are the processors' own views at that block, and author comes from each circuit's TapedOut log (null where no log was located). Keys, labels and categories are editorial.`,
    chainId: X_LAYER.chainId,
    rpcUrls: rpc.urlsUsed(),
    pinnedAtBlock: Number(pin.number),
    pinnedBlockHash: pin.hash,
    pinnedOn: pin.timestamp.slice(0, 10),
    evidence: EVIDENCE_FILE,
    modules: modules.map((module) => module.record),
  };
  // The app loads the registry without parsing it, so this is the last check before it ships.
  const checked = curatedRegistrySchema.safeParse(registry);
  if (!checked.success) {
    evidence.problems.push(
      ...checked.error.issues.map(
        (issue) =>
          `the registry does not match curatedRegistrySchema at ${issue.path.join(".") || "its top level"}: ${issue.message}`,
      ),
    );
  }
  return registry;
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
    subject: "Curated module registry of @gatequest/content",
    script: SCRIPT_FILE,
    command: COMMAND,
    readOnly:
      "Only eth_chainId, eth_blockNumber, eth_getBlockByNumber, eth_getCode, eth_call and eth_getLogs were sent. No transaction was signed or broadcast.",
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
    pinnedBlock: null,
    factory: null,
    modules: [],
    requests: [],
  };

  let registry;
  try {
    registry = await run(rpc, evidence);
  } catch (error) {
    evidence.problems.push(`run stopped: ${errorText(error)}`);
  }
  evidence.completedAt = new Date().toISOString();
  evidence.rpc.used = rpc.urlsUsed();
  evidence.requests = rpc.requests;

  if (registry === undefined || evidence.problems.length > 0) {
    evidence.outcome = "failed";
    const stamp = evidence.completedAt.replace(/[:.]/g, "-");
    const file = await writeRepoFile(
      `evidence/chain/curated-modules-failed-${stamp}.json`,
      evidenceJson(evidence),
    );
    for (const problem of evidence.problems) console.error(`[pin] ${problem}`);
    console.error(
      `[pin] FAILED; ${REGISTRY_FILE} was not changed. Evidence: ${file}`,
    );
    process.exitCode = 1;
    return;
  }
  evidence.outcome = "ok";
  await writeRepoFile(REGISTRY_FILE, formatJson(registry));
  await writeRepoFile(EVIDENCE_FILE, evidenceJson(evidence));
  log(
    `wrote ${registry.modules.length} modules pinned at block ${registry.pinnedAtBlock} to ${REGISTRY_FILE}; ${rpc.requests.length} requests, evidence in ${EVIDENCE_FILE}`,
  );
}

await main();
