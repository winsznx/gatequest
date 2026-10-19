#!/usr/bin/env node
// Rehearses GateQuest's TapeOut write path on a local anvil fork of X Layer mainnet:
//   a. REF-only parent from an address that holds no transistors
//   b. half adder built from two circuits by two other authors
//   c. cross-CPU REF
//   d. nested composition (3-input AND from two REFs; REF of a REF)
//   e. NAND path: mint (zero and non-zero mintPrice), createCPU, burn-on-tapeout, refunds of overpayment
//   f. revert cases with their exact revert data
//   g. dry run of check (a) on the public RPC with eth_call + a balance state override (no broadcast)
//
//   node rpc-retry-proxy.mjs &   # anvil 1.7.1 panics on the public RPC's intermittent 502s; the relay retries them
//   anvil --fork-url http://127.0.0.1:8648 --chain-id 196 --port 8647 --auto-impersonate --fork-block-number <N>
//   FORK_RPC=http://127.0.0.1:8647 node fork-verify.mjs [--json <out.json>]
//
// Every state-changing request goes to FORK_RPC, which must be a local anvil fork of chain 196 (checked
// before anything is sent). PUBLIC_RPC (default https://rpc.xlayer.tech) only ever receives the
// read-only methods in PUBLIC_METHODS. The fork state is snapshotted first and reverted at the end.

import { writeFileSync } from "node:fs";
import {
  createTestClient,
  decodeErrorResult,
  encodeFunctionData,
  getAddress,
  http,
  keccak256,
  parseEventLogs,
  publicActions,
  toFunctionSelector,
  toHex,
  walletActions,
  zeroAddress,
} from "viem";
import {
  beaconAbi,
  circuitsAbi,
  EIP1967_IMPLEMENTATION_SLOT,
  factoryAbi,
  formatOkb,
  IMPLEMENTATION_CODEHASH,
  inputVector,
  LATCH_ID,
  latch,
  NAND_ID,
  nand,
  netlist,
  ref,
  sameAddress,
  transistorsAbi,
  unpackBits,
  XLAYER,
  xLayerChain,
} from "./tapeout-lib.mjs";

const FORK_RPC = process.env.FORK_RPC ?? "http://127.0.0.1:8647";
const PUBLIC_RPC = process.env.PUBLIC_RPC ?? XLAYER.publicRpc;
const PUBLIC_METHODS = new Set([
  "eth_chainId",
  "eth_blockNumber",
  "eth_gasPrice",
  "eth_getBalance",
  "eth_call",
  "eth_estimateGas",
]);
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

// Children found on mainnet by live-reads.mjs at block 73,514,778; checks a-2 and b-1 re-verify them on the fork.
const XOR = { cpu: XLAYER.cpu0, id: 1n }; // TapeOut's own XOR, owned by the protocol wallet
const AND = { cpu: "0x6F74553bAe997e896AD76BaC27401602A01790E8", id: 1n }; // CPU #254 "Policy Processor"
const LATCH_CIRCUIT = { cpu: XLAYER.cpu0, id: 4n }; // nIn 0, nOut 1, nState 2
const ZERO_PRICE_CPU = "0x0952Bf12F53419eB8AbB986d16974486b43603C9"; // CPU #289, mintPrice 0, supply left
const PAID_CPU = "0x8c1dCEd6E3B066c590ea9A172C0BCe59C1d2e125"; // CPU #182 "KHG", mintPrice 0.001 OKB, nothing minted yet
const CPU0_TRANSISTORS = "0xbe0eeE424C49d44592e4D498740F5B031Ef8e26D";

const ONE_OKB = 10n ** 18n;
const AND_NETLIST = netlist(nand(2, 3), nand(4, 4));

const argValue = (flag) => {
  const i = process.argv.indexOf(flag);
  return i === -1 ? undefined : process.argv[i + 1];
};

class CheckFailure extends Error {}
const expect = (condition, message) => {
  if (!condition) throw new CheckFailure(message);
};
const stringify = (v) =>
  JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x));

const rawRpc = async (url, method, params) => {
  if (url === PUBLIC_RPC && !PUBLIC_METHODS.has(method))
    throw new Error(`refusing to send ${method} to the public RPC`);
  for (let attempt = 0; ; attempt += 1) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    if ((res.status === 429 || res.status >= 500) && attempt < 6) {
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
      continue;
    }
    const body = await res.json();
    return body.error ? { error: body.error } : { result: body.result };
  }
};

// ---------------------------------------------------------------------------------------------- safety
const forkUrl = new URL(FORK_RPC);
if (!LOCAL_HOSTS.has(forkUrl.hostname))
  throw new Error(`FORK_RPC must be a local anvil node, got ${FORK_RPC}`);
const nodeInfo = await rawRpc(FORK_RPC, "anvil_nodeInfo", []);
if (nodeInfo.error)
  throw new Error(
    `FORK_RPC does not answer anvil_nodeInfo: ${nodeInfo.error.message}`,
  );
if (nodeInfo.result.environment.chainId !== XLAYER.chainId)
  throw new Error(
    `fork chain id ${nodeInfo.result.environment.chainId} is not 196`,
  );
if (!nodeInfo.result.forkConfig?.forkBlockNumber)
  throw new Error("anvil is not running in fork mode");

const fork = createTestClient({
  chain: xLayerChain(FORK_RPC),
  mode: "anvil",
  transport: http(FORK_RPC, { timeout: 120_000 }),
  pollingInterval: 50,
})
  .extend(publicActions)
  .extend(walletActions);

const publicGasPrice = BigInt(
  (await rawRpc(PUBLIC_RPC, "eth_gasPrice", [])).result,
);
const snapshotId = await fork.snapshot();

// ---------------------------------------------------------------------------------------------- harness
const results = [];
const costs = [];
const check = async (id, title, fn) => {
  const started = Date.now();
  try {
    const detail = (await fn()) ?? {};
    results.push({ ...detail, id, title, pass: true });
    const gas =
      detail.gasUsed !== undefined
        ? ` (gas ${detail.gasUsed.toLocaleString("en-US")})`
        : "";
    console.log(`PASS ${id} ${title}${gas}`);
  } catch (error) {
    const message =
      error instanceof CheckFailure
        ? error.message
        : (error.shortMessage ?? error.message);
    results.push({ id, title, pass: false, error: message });
    console.log(`FAIL ${id} ${title}: ${message}`);
  }
  results.at(-1).ms = Date.now() - started;
};

const read = (address, abi, functionName, args = []) =>
  fork.readContract({ address, abi, functionName, args });
const readCircuit = (cpu, functionName, args = []) =>
  read(cpu, circuitsAbi, functionName, args);
const nandBalance = (transistors, who) =>
  read(transistors, transistorsAbi, "balanceOf", [who, NAND_ID]);
const latchBalance = (transistors, who) =>
  read(transistors, transistorsAbi, "balanceOf", [who, LATCH_ID]);

const syntheticAddress = (label) =>
  getAddress(
    `0x${keccak256(toHex(`gatequest/fork-verify/${label}`)).slice(-40)}`,
  );
const freshFundedAccount = async (label) => {
  const address = syntheticAddress(label);
  const [balance, nonce, code] = await Promise.all([
    fork.getBalance({ address }),
    fork.getTransactionCount({ address }),
    fork.getCode({ address }),
  ]);
  expect(
    balance === 0n && nonce === 0 && !code,
    `${label} ${address} is not fresh on mainnet (balance ${balance}, nonce ${nonce})`,
  );
  await fork.setBalance({ address, value: ONE_OKB });
  return address;
};

const truthTable = async (cpu, id, nIn, nOut) => {
  const rows = [];
  for (let v = 0; v < 2 ** nIn; v += 1)
    rows.push(
      unpackBits(
        await readCircuit(cpu, "eval", [id, inputVector(v, nIn)]),
        nOut,
      ),
    );
  return rows;
};
const evalGas = (cpu, id, nIn) =>
  fork.estimateGas({
    to: cpu,
    data: encodeFunctionData({
      abi: circuitsAbi,
      functionName: "eval",
      args: [id, inputVector(2 ** nIn - 1, nIn)],
    }),
  });

const decodeRevert = (data) => {
  if (!data || data === "0x") return { name: "empty revert data" };
  try {
    const decoded = decodeErrorResult({
      abi: [...circuitsAbi, ...transistorsAbi, ...factoryAbi],
      data,
    });
    return { name: decoded.errorName, args: decoded.args };
  } catch {
    return { name: "undecoded" };
  }
};
const simulate = async (
  { from, to, data, value = 0n },
  url = FORK_RPC,
  extraParams = [],
) => {
  const tx = { from, to, data, value: toHex(value) };
  const res = await rawRpc(url, "eth_call", [tx, "latest", ...extraParams]);
  if (!res.error) return { reverted: false, result: res.result };
  const raw =
    typeof res.error.data === "string" ? res.error.data : res.error.data?.data;
  return {
    reverted: true,
    message: res.error.message,
    data: raw,
    decoded: decodeRevert(raw),
  };
};
const expectRevert = async (tx, expectedReason) => {
  const sim = await simulate(tx);
  expect(
    sim.reverted,
    `expected revert "${expectedReason}", call succeeded with ${sim.result}`,
  );
  const got =
    sim.decoded.name === "Error" ? sim.decoded.args[0] : sim.decoded.name;
  expect(
    got === expectedReason,
    `expected "${expectedReason}", got ${stringify(sim.decoded)} (${sim.message})`,
  );
  return {
    revertData: sim.data,
    decoded: sim.decoded,
    rpcMessage: sim.message,
  };
};

const send = async ({ from, to, data, value = 0n, label }) => {
  const estimate = await fork.estimateGas({ account: from, to, data, value });
  const hash = await fork.sendTransaction({ account: from, to, data, value });
  const receipt = await fork.waitForTransactionReceipt({ hash });
  expect(
    receipt.status === "success",
    `${label} reverted on the fork (tx ${hash})`,
  );
  const gasCost = receipt.gasUsed * publicGasPrice;
  costs.push({
    label,
    value,
    gasUsed: receipt.gasUsed,
    estimate,
    gasCostAtLiveGasPrice: gasCost,
    totalAtLiveGasPrice: value + gasCost,
  });
  return { receipt, estimate, hash };
};

const tapeoutData = (nl, nIn, nOut) =>
  encodeFunctionData({
    abi: circuitsAbi,
    functionName: "tapeout",
    args: [nl, nIn, nOut],
  });
const tapeout = async ({ from, cpu, nl, nIn, nOut, label }) => {
  const fee = await readCircuit(cpu, "TAPEOUT_FEE");
  const transistors = await readCircuit(cpu, "transistors");
  const [treasuryBefore, senderBefore, nandBefore, latchBefore, nextIdBefore] =
    await Promise.all([
      fork.getBalance({ address: XLAYER.treasury }),
      fork.getBalance({ address: from }),
      nandBalance(transistors, from),
      latchBalance(transistors, from),
      readCircuit(cpu, "nextId"),
    ]);
  const { receipt, estimate, hash } = await send({
    from,
    to: cpu,
    data: tapeoutData(nl, nIn, nOut),
    value: fee,
    label,
  });
  const events = parseEventLogs({
    abi: [...circuitsAbi, ...transistorsAbi],
    logs: receipt.logs,
  });
  const tapedOut = events.find(
    (e) => e.eventName === "TapedOut" && sameAddress(e.address, cpu),
  );
  expect(tapedOut, "no TapedOut event");
  const minted = events.find(
    (e) =>
      e.eventName === "Transfer" &&
      sameAddress(e.address, cpu) &&
      e.args.from === zeroAddress,
  );
  expect(
    minted && sameAddress(minted.args.to, from),
    "circuit NFT not minted to the sender",
  );
  expect(
    !events.some((e) => e.eventName === "FeeHeld"),
    "fee was held instead of forwarded to TREASURY",
  );
  const burns = events
    .filter(
      (e) =>
        e.eventName === "TransferSingle" && sameAddress(e.args.to, zeroAddress),
    )
    .map((e) => ({
      transistors: e.address,
      id: e.args.id,
      value: e.args.value,
    }));
  const [treasuryAfter, senderAfter, nandAfter, latchAfter] = await Promise.all(
    [
      fork.getBalance({ address: XLAYER.treasury }),
      fork.getBalance({ address: from }),
      nandBalance(transistors, from),
      latchBalance(transistors, from),
    ],
  );
  const gasPaidOnFork = receipt.gasUsed * receipt.effectiveGasPrice;
  expect(
    treasuryAfter - treasuryBefore === fee,
    `TREASURY received ${treasuryAfter - treasuryBefore}, expected ${fee}`,
  );
  expect(
    senderBefore - senderAfter === fee + gasPaidOnFork,
    "sender paid more than TAPEOUT_FEE + gas",
  );
  return {
    circuitId: tapedOut.args.circuitId,
    fee,
    hash,
    gasUsed: receipt.gasUsed,
    estimate,
    gateCount: tapedOut.args.gateCount,
    nState: tapedOut.args.nState,
    burns,
    nandBefore,
    nandAfter,
    latchBefore,
    latchAfter,
    nextIdBefore,
    eventTopics: receipt.logs.map((l) => ({
      address: l.address,
      topic0: l.topics[0],
    })),
  };
};

const assertCircuit = async (
  cpu,
  id,
  { nl, nIn, nOut, nState, gateCount, owner },
) => {
  const [storedNetlist, info, storedOwner, nextId, tokenUri] =
    await Promise.all([
      readCircuit(cpu, "netlist", [id]),
      readCircuit(cpu, "circuitInfo", [id]),
      readCircuit(cpu, "ownerOf", [id]),
      readCircuit(cpu, "nextId"),
      readCircuit(cpu, "tokenURI", [id]),
    ]);
  expect(
    storedNetlist.toLowerCase() === nl.toLowerCase(),
    `netlist(${id}) ${storedNetlist} != submitted ${nl}`,
  );
  expect(
    stringify(info) === stringify([nIn, nOut, nState, gateCount]),
    `circuitInfo(${id}) = ${stringify(info)}`,
  );
  expect(sameAddress(storedOwner, owner), `ownerOf(${id}) = ${storedOwner}`);
  expect(
    nextId === id,
    `nextId ${nextId} != new id ${id} (nextId is the last assigned id)`,
  );
  return { circuitInfo: info, owner: storedOwner, nextId, tokenUri };
};

const rowsToBits = (rows) => rows.map((r) => r.join("")).join(",");

// solc pushes a selector with its leading zero bytes dropped (0x00fdd58e becomes PUSH3 0xfdd58e).
const dispatcherPush = (selector) => {
  const significant = selector.slice(2).replace(/^(00)+/, "");
  return `${(0x5f + significant.length / 2).toString(16)}${significant}`;
};

// ---------------------------------------------------------------------------------------------- env
const env = {};
await check(
  "env-1",
  "FORK_RPC is a local anvil fork of X Layer (chain 196)",
  async () => {
    const chainId = await fork.getChainId();
    expect(chainId === XLAYER.chainId, `chain id ${chainId}`);
    Object.assign(env, {
      forkRpc: FORK_RPC,
      forkUrl: nodeInfo.result.forkConfig.forkUrl,
      forkBlockNumber: nodeInfo.result.forkConfig.forkBlockNumber,
      anvilHardfork: nodeInfo.result.hardFork,
      publicGasPriceWei: publicGasPrice,
    });
    return { ...env };
  },
);

await check(
  "env-2",
  "implementations behind the factory proxy and both beacons match the pinned addresses and code hashes",
  async () => {
    const slot = await fork.getStorageAt({
      address: XLAYER.factory,
      slot: EIP1967_IMPLEMENTATION_SLOT,
    });
    const factoryImpl = getAddress(`0x${slot.slice(-40)}`);
    const transistorImpl = await read(
      XLAYER.transistorBeacon,
      beaconAbi,
      "implementation",
    );
    const circuitImpl = await read(
      XLAYER.circuitBeacon,
      beaconAbi,
      "implementation",
    );
    const hashes = {
      factory: keccak256(await fork.getCode({ address: factoryImpl })),
      transistors: keccak256(await fork.getCode({ address: transistorImpl })),
      circuits: keccak256(await fork.getCode({ address: circuitImpl })),
    };
    expect(
      sameAddress(factoryImpl, XLAYER.factoryImpl),
      `factory impl ${factoryImpl}`,
    );
    expect(
      sameAddress(transistorImpl, XLAYER.transistorImpl),
      `transistor impl ${transistorImpl}`,
    );
    expect(
      sameAddress(circuitImpl, XLAYER.circuitImpl),
      `circuit impl ${circuitImpl}`,
    );
    for (const [k, v] of Object.entries(hashes))
      expect(v === IMPLEMENTATION_CODEHASH[k], `${k} code hash ${v}`);
    const [owner, isSealed] = await Promise.all([
      read(XLAYER.factory, factoryAbi, "owner"),
      read(XLAYER.factory, factoryAbi, "isSealed"),
    ]);
    return {
      factoryImpl,
      transistorImpl,
      circuitImpl,
      hashes,
      owner,
      isSealed,
    };
  },
);

await check(
  "env-3",
  "every function in abi/*.json has its selector in the implementation dispatcher",
  async () => {
    const missing = [];
    let checked = 0;
    for (const [abi, impl] of [
      [factoryAbi, XLAYER.factoryImpl],
      [transistorsAbi, XLAYER.transistorImpl],
      [circuitsAbi, XLAYER.circuitImpl],
    ]) {
      const code = (await fork.getCode({ address: impl })).toLowerCase();
      for (const item of abi.filter((x) => x.type === "function")) {
        checked += 1;
        if (!code.includes(dispatcherPush(toFunctionSelector(item))))
          missing.push(`${impl}:${item.name}`);
      }
    }
    expect(missing.length === 0, `missing selectors: ${missing.join(", ")}`);
    return { functionsChecked: checked };
  },
);

const fees = {};
await check(
  "env-4",
  "live fee reads on the fork (TAPEOUT_FEE, deployFee, protocolFee, mintPrice)",
  async () => {
    fees.tapeoutFeeCpu0 = await readCircuit(XLAYER.cpu0, "TAPEOUT_FEE");
    fees.tapeoutFeeAndCpu = await readCircuit(AND.cpu, "TAPEOUT_FEE");
    fees.deployFee = await read(XLAYER.factory, factoryAbi, "deployFee");
    fees.factoryProtocolFee = await read(
      XLAYER.factory,
      factoryAbi,
      "protocolFee",
    );
    fees.treasury = await readCircuit(XLAYER.cpu0, "TREASURY");
    expect(
      sameAddress(fees.treasury, XLAYER.treasury),
      `TREASURY ${fees.treasury}`,
    );
    expect(
      fees.tapeoutFeeCpu0 > 0n && fees.tapeoutFeeCpu0 === fees.tapeoutFeeAndCpu,
      "TAPEOUT_FEE differs between CPUs",
    );
    return Object.fromEntries(
      Object.entries(fees).map(([k, v]) => [
        k,
        typeof v === "bigint" ? `${v} (${formatOkb(v)})` : v,
      ]),
    );
  },
);

// ---------------------------------------------------------------------------------------------- a
const parentA = {
  nl: netlist(ref(XOR.cpu, XOR.id, [2, 3], 1)),
  nIn: 2,
  nOut: 1,
};
let authorA;
let circuitA;
await check(
  "a-1",
  "author A is a fresh address with no OKB, no nonce and no transistors (funded only on the fork)",
  async () => {
    authorA = await freshFundedAccount("author-a");
    const [nandA, latchA] = await Promise.all([
      nandBalance(CPU0_TRANSISTORS, authorA),
      latchBalance(CPU0_TRANSISTORS, authorA),
    ]);
    expect(
      nandA === 0n && latchA === 0n,
      `author A holds NAND ${nandA}, LATCH ${latchA} on CPU #0`,
    );
    return { authorA };
  },
);

await check(
  "a-2",
  "child: CPU #0 circuit #1 is a 4-gate XOR owned by another address",
  async () => {
    const [info, owner] = await Promise.all([
      readCircuit(XOR.cpu, "circuitInfo", [XOR.id]),
      readCircuit(XOR.cpu, "ownerOf", [XOR.id]),
    ]);
    const rows = await truthTable(XOR.cpu, XOR.id, 2, 1);
    expect(
      stringify(info) === stringify([2, 1, 0, 4]),
      `circuitInfo ${stringify(info)}`,
    );
    expect(rowsToBits(rows) === "0,1,1,0", `truth table ${rowsToBits(rows)}`);
    expect(!sameAddress(owner, authorA), "child owned by author A");
    return {
      owner,
      circuitInfo: info,
      evalGas: await evalGas(XOR.cpu, XOR.id, 2),
    };
  },
);

await check(
  "a-3",
  "REF-only parent tapes out on CPU #0 paying exactly TAPEOUT_FEE, burning no transistors",
  async () => {
    circuitA = await tapeout({
      from: authorA,
      cpu: XLAYER.cpu0,
      ...parentA,
      label: "a: REF-only parent on CPU #0",
    });
    expect(circuitA.burns.length === 0, `burned ${stringify(circuitA.burns)}`);
    expect(
      circuitA.nandAfter === 0n && circuitA.latchAfter === 0n,
      "transistor balance changed",
    );
    expect(
      circuitA.gateCount === 4 && circuitA.nState === 0,
      `TapedOut gateCount ${circuitA.gateCount} nState ${circuitA.nState}`,
    );
    return {
      ...circuitA,
      netlist: parentA.nl,
      calldataBytes: (tapeoutData(parentA.nl, 2, 1).length - 2) / 2,
    };
  },
);

await check(
  "a-4",
  "read back netlist, circuitInfo, ownerOf and nextId of the new parent",
  async () =>
    assertCircuit(XLAYER.cpu0, circuitA.circuitId, {
      ...parentA,
      nState: 0,
      gateCount: 4,
      owner: authorA,
    }),
);

await check(
  "a-5",
  "parent eval over all 4 inputs is XOR, and step() agrees",
  async () => {
    const rows = await truthTable(XLAYER.cpu0, circuitA.circuitId, 2, 1);
    expect(rowsToBits(rows) === "0,1,1,0", `truth table ${rowsToBits(rows)}`);
    const [newState, out] = await readCircuit(XLAYER.cpu0, "step", [
      circuitA.circuitId,
      "0x",
      inputVector(1, 2),
    ]);
    expect(
      newState === "0x" && out === "0x01",
      `step returned ${newState}, ${out}`,
    );
    return {
      truthTable: rowsToBits(rows),
      evalGas: await evalGas(XLAYER.cpu0, circuitA.circuitId, 2),
    };
  },
);

// ---------------------------------------------------------------------------------------------- b
let halfAdder;
let authorB;
const parentB = {
  nl: netlist(ref(XOR.cpu, XOR.id, [2, 3], 1), ref(AND.cpu, AND.id, [2, 3], 1)),
  nIn: 2,
  nOut: 2,
};
await check(
  "b-1",
  "child: CPU #254 circuit #1 is a 2-gate AND by a third author",
  async () => {
    const [info, andOwner, xorOwner] = await Promise.all([
      readCircuit(AND.cpu, "circuitInfo", [AND.id]),
      readCircuit(AND.cpu, "ownerOf", [AND.id]),
      readCircuit(XOR.cpu, "ownerOf", [XOR.id]),
    ]);
    const rows = await truthTable(AND.cpu, AND.id, 2, 1);
    expect(
      stringify(info) === stringify([2, 1, 0, 2]),
      `circuitInfo ${stringify(info)}`,
    );
    expect(rowsToBits(rows) === "0,0,0,1", `truth table ${rowsToBits(rows)}`);
    expect(!sameAddress(andOwner, xorOwner), "AND and XOR have the same owner");
    expect(
      await read(XLAYER.factory, factoryAbi, "isCPU", [AND.cpu]),
      "AND cpu not registered",
    );
    return {
      andOwner,
      xorOwner,
      netlist: await readCircuit(AND.cpu, "netlist", [AND.id]),
    };
  },
);

await check(
  "b-2",
  "two-author half adder (REF XOR + REF AND) tapes out from a second fresh address",
  async () => {
    authorB = await freshFundedAccount("author-b");
    halfAdder = await tapeout({
      from: authorB,
      cpu: XLAYER.cpu0,
      ...parentB,
      label: "b: half adder, 2 REFs",
    });
    expect(
      halfAdder.burns.length === 0,
      `burned ${stringify(halfAdder.burns)}`,
    );
    await assertCircuit(XLAYER.cpu0, halfAdder.circuitId, {
      ...parentB,
      nState: 0,
      gateCount: 6,
      owner: authorB,
    });
    return halfAdder;
  },
);

await check(
  "b-3",
  "half adder outputs are [sum = XOR, carry = AND] for all 4 inputs",
  async () => {
    const raw = [];
    for (let v = 0; v < 4; v += 1)
      raw.push(
        await readCircuit(XLAYER.cpu0, "eval", [
          halfAdder.circuitId,
          inputVector(v, 2),
        ]),
      );
    expect(
      stringify(raw) === stringify(["0x00", "0x01", "0x01", "0x02"]),
      `eval bytes ${stringify(raw)}`,
    );
    return {
      evalBytes: raw,
      evalGas: await evalGas(XLAYER.cpu0, halfAdder.circuitId, 2),
    };
  },
);

// ---------------------------------------------------------------------------------------------- c
await check(
  "c-1",
  "cross-CPU REF: parent on CPU #254 referencing the XOR on CPU #0",
  async () => {
    const otherNextBefore = await readCircuit(XLAYER.cpu0, "nextId");
    const t = await tapeout({
      from: authorA,
      cpu: AND.cpu,
      ...parentA,
      label: "c: REF-only parent on CPU #254 -> CPU #0",
    });
    await assertCircuit(AND.cpu, t.circuitId, {
      ...parentA,
      nState: 0,
      gateCount: 4,
      owner: authorA,
    });
    const rows = await truthTable(AND.cpu, t.circuitId, 2, 1);
    expect(rowsToBits(rows) === "0,1,1,0", `truth table ${rowsToBits(rows)}`);
    expect(
      (await readCircuit(XLAYER.cpu0, "nextId")) === otherNextBefore,
      "CPU #0 nextId changed",
    );
    expect(t.burns.length === 0, "burned transistors");
    return t;
  },
);

// ---------------------------------------------------------------------------------------------- d
await check(
  "d-1",
  "nested composition: 3-input AND from two REFs to the same AND child",
  async () => {
    const nl = netlist(
      ref(AND.cpu, AND.id, [2, 3], 1),
      ref(AND.cpu, AND.id, [5, 4], 1),
    );
    const t = await tapeout({
      from: authorB,
      cpu: XLAYER.cpu0,
      nl,
      nIn: 3,
      nOut: 1,
      label: "d: 3-input AND, 2 REFs",
    });
    await assertCircuit(XLAYER.cpu0, t.circuitId, {
      nl,
      nIn: 3,
      nOut: 1,
      nState: 0,
      gateCount: 4,
      owner: authorB,
    });
    const rows = await truthTable(XLAYER.cpu0, t.circuitId, 3, 1);
    expect(
      rowsToBits(rows) === "0,0,0,0,0,0,0,1",
      `truth table ${rowsToBits(rows)}`,
    );
    return {
      ...t,
      truthTable: rowsToBits(rows),
      evalGas: await evalGas(XLAYER.cpu0, t.circuitId, 3),
    };
  },
);

await check(
  "d-2",
  "REF of a REF: parent referencing the parent from check a (depth 2)",
  async () => {
    const nl = netlist(ref(XLAYER.cpu0, circuitA.circuitId, [2, 3], 1));
    const t = await tapeout({
      from: authorB,
      cpu: XLAYER.cpu0,
      nl,
      nIn: 2,
      nOut: 1,
      label: "d: REF of a REF",
    });
    await assertCircuit(XLAYER.cpu0, t.circuitId, {
      nl,
      nIn: 2,
      nOut: 1,
      nState: 0,
      gateCount: 4,
      owner: authorB,
    });
    const rows = await truthTable(XLAYER.cpu0, t.circuitId, 2, 1);
    expect(rowsToBits(rows) === "0,1,1,0", `truth table ${rowsToBits(rows)}`);
    expect(t.burns.length === 0, "burned transistors");
    return { ...t, evalGas: await evalGas(XLAYER.cpu0, t.circuitId, 2) };
  },
);

// ---------------------------------------------------------------------------------------------- e
const mintData = (id, amount) =>
  encodeFunctionData({
    abi: transistorsAbi,
    functionName: "mint",
    args: [id, amount],
  });
const terms = async (cpu) => {
  const transistors = await readCircuit(cpu, "transistors");
  const [mintPrice, protocolFee, supplyCap, minted, creator, protocolWallet] =
    await Promise.all(
      [
        "mintPrice",
        "protocolFee",
        "supplyCap",
        "minted",
        "creator",
        "protocolWallet",
      ].map((fn) => read(transistors, transistorsAbi, fn)),
    );
  return {
    transistors,
    mintPrice,
    protocolFee,
    supplyCap,
    minted,
    creator,
    protocolWallet,
  };
};
const owed = (transistors, who) =>
  read(transistors, transistorsAbi, "owed", [who]);

let authorD;
await check(
  "e-1",
  "mint 2 NAND on a mintPrice-0 CPU (#289) paying exactly protocolFee",
  async () => {
    authorD = await freshFundedAccount("author-d");
    const t = await terms(ZERO_PRICE_CPU);
    expect(t.mintPrice === 0n, `mintPrice ${t.mintPrice}`);
    const value = 2n * t.mintPrice + t.protocolFee;
    const owedPwBefore = await owed(t.transistors, t.protocolWallet);
    const { receipt } = await send({
      from: authorD,
      to: t.transistors,
      data: mintData(NAND_ID, 2n),
      value,
      label: "e: mint 2 NAND, mintPrice 0",
    });
    expect(
      (await nandBalance(t.transistors, authorD)) === 2n,
      "NAND balance is not 2",
    );
    expect(
      (await owed(t.transistors, t.protocolWallet)) - owedPwBefore ===
        t.protocolFee,
      "protocolFee not credited to protocolWallet",
    );
    return { ...t, value, gasUsed: receipt.gasUsed };
  },
);

await check(
  "e-2",
  "tape out a 2-NAND AND on CPU #289; exactly 2 NAND are burned",
  async () => {
    const t = await tapeout({
      from: authorD,
      cpu: ZERO_PRICE_CPU,
      nl: AND_NETLIST,
      nIn: 2,
      nOut: 1,
      label: "e: 2-NAND AND on CPU #289",
    });
    const { transistors } = await terms(ZERO_PRICE_CPU);
    const [burn, ...extra] = t.burns;
    expect(burn && extra.length === 0, `burns ${stringify(t.burns)}`);
    expect(
      sameAddress(burn.transistors, transistors) &&
        burn.id === NAND_ID &&
        burn.value === 2n,
      `burns ${stringify(t.burns)}`,
    );
    expect(
      t.nandBefore === 2n && t.nandAfter === 0n,
      `NAND ${t.nandBefore} -> ${t.nandAfter}`,
    );
    await assertCircuit(ZERO_PRICE_CPU, t.circuitId, {
      nl: AND_NETLIST,
      nIn: 2,
      nOut: 1,
      nState: 0,
      gateCount: 2,
      owner: authorD,
    });
    const rows = await truthTable(ZERO_PRICE_CPU, t.circuitId, 2, 1);
    expect(rowsToBits(rows) === "0,0,0,1", `truth table ${rowsToBits(rows)}`);
    return t;
  },
);

await check(
  "e-3",
  "mint on a paid CPU (#182): underpay reverts, exact pay credits the creator, overpay is credited back to the minter",
  async () => {
    const t = await terms(PAID_CPU);
    expect(t.mintPrice > 0n, "mintPrice is 0");
    const exact = 2n * t.mintPrice + t.protocolFee;
    const under = await expectRevert(
      {
        from: authorD,
        to: t.transistors,
        data: mintData(NAND_ID, 2n),
        value: exact - 1n,
      },
      "insufficient",
    );
    const creatorBefore = await owed(t.transistors, t.creator);
    const first = await send({
      from: authorD,
      to: t.transistors,
      data: mintData(NAND_ID, 2n),
      value: exact,
      label: "e: mint 2 NAND, mintPrice 0.001 (first mint on CPU)",
    });
    expect(
      (await owed(t.transistors, t.creator)) - creatorBefore ===
        2n * t.mintPrice,
      "creator not credited amount*mintPrice",
    );
    const excess = 10n ** 14n;
    const second = await send({
      from: authorD,
      to: t.transistors,
      data: mintData(NAND_ID, 1n),
      value: t.mintPrice + t.protocolFee + excess,
      label: "e: mint 1 NAND with 0.0001 OKB excess",
    });
    const credited = await owed(t.transistors, authorD);
    expect(
      credited === excess,
      `minter credited ${credited}, expected ${excess}`,
    );
    const before = await fork.getBalance({ address: authorD });
    const w = await send({
      from: authorD,
      to: t.transistors,
      data: encodeFunctionData({
        abi: transistorsAbi,
        functionName: "withdraw",
      }),
      label: "e: transistors.withdraw() of the excess",
    });
    const after = await fork.getBalance({ address: authorD });
    expect(
      after - before ===
        excess - w.receipt.gasUsed * w.receipt.effectiveGasPrice,
      "withdraw did not return the excess",
    );
    expect(
      (await nandBalance(t.transistors, authorD)) === 3n,
      "NAND balance is not 3",
    );
    return {
      ...t,
      exactValue: exact,
      underpayRevert: under,
      firstMintGas: first.receipt.gasUsed,
      secondMintGas: second.receipt.gasUsed,
      withdrawGas: w.receipt.gasUsed,
      refundCredited: credited,
    };
  },
);

let newCpu;
let authorE;
await check(
  "e-4",
  "createCPU(mintPrice 0): underpay reverts, exact deployFee succeeds, overpay is credited back via factory.owed",
  async () => {
    authorE = await freshFundedAccount("author-e");
    const deployFee = await read(XLAYER.factory, factoryAbi, "deployFee");
    const args = [
      "GateQuest Fork Rehearsal",
      "GQFR",
      "Created on a local anvil fork only. Never broadcast.",
      10_000n,
      0n,
    ];
    const data = encodeFunctionData({
      abi: factoryAbi,
      functionName: "createCPU",
      args,
    });
    const under = await expectRevert(
      { from: authorE, to: XLAYER.factory, data, value: deployFee - 1n },
      "deploy fee",
    );
    const countBefore = await read(XLAYER.factory, factoryAbi, "cpuCount");
    const pw = await read(XLAYER.factory, factoryAbi, "protocolWallet");
    const pwOwedBefore = await read(XLAYER.factory, factoryAbi, "owed", [pw]);
    const { receipt } = await send({
      from: authorE,
      to: XLAYER.factory,
      data,
      value: deployFee,
      label: "e: createCPU at exactly deployFee",
    });
    const created = parseEventLogs({
      abi: factoryAbi,
      logs: receipt.logs,
      eventName: "CPUCreated",
    })[0];
    expect(
      created && sameAddress(created.args.creator, authorE),
      "no CPUCreated for author E",
    );
    newCpu = {
      circuits: created.args.circuits,
      transistors: created.args.transistors,
    };
    expect(
      await read(XLAYER.factory, factoryAbi, "isCPU", [newCpu.circuits]),
      "new CPU not registered",
    );
    expect(
      (await read(XLAYER.factory, factoryAbi, "cpuCount")) === countBefore + 1n,
      "cpuCount did not grow",
    );
    expect(
      (await read(XLAYER.factory, factoryAbi, "owed", [pw])) - pwOwedBefore ===
        deployFee,
      "deployFee not credited to protocolWallet",
    );
    const excess = 10n ** 15n;
    const over = await send({
      from: authorE,
      to: XLAYER.factory,
      data,
      value: deployFee + excess,
      label: "e: createCPU with 0.001 OKB excess",
    });
    const credited = await read(XLAYER.factory, factoryAbi, "owed", [authorE]);
    expect(
      credited === excess,
      `factory.owed(author E) = ${credited}, expected ${excess}`,
    );
    const before = await fork.getBalance({ address: authorE });
    const w = await send({
      from: authorE,
      to: XLAYER.factory,
      data: encodeFunctionData({ abi: factoryAbi, functionName: "withdraw" }),
      label: "e: factory.withdraw() of the excess",
    });
    const after = await fork.getBalance({ address: authorE });
    expect(
      after - before ===
        excess - w.receipt.gasUsed * w.receipt.effectiveGasPrice,
      "factory withdraw did not return the excess",
    );
    return {
      deployFee,
      newCpu,
      underpayRevert: under,
      gasUsed: receipt.gasUsed,
      overpayGas: over.receipt.gasUsed,
      withdrawGas: w.receipt.gasUsed,
      refundCredited: credited,
    };
  },
);

await check(
  "e-5",
  "on the new CPU: mint 2 NAND for protocolFee only, tape out the AND, then host a REF composite",
  async () => {
    const t = await terms(newCpu.circuits);
    expect(
      t.mintPrice === 0n &&
        t.supplyCap === 10_000n &&
        sameAddress(t.creator, authorE),
      `terms ${stringify(t)}`,
    );
    const mint = await send({
      from: authorE,
      to: t.transistors,
      data: mintData(NAND_ID, 2n),
      value: t.protocolFee,
      label: "e: mint 2 NAND on new CPU (first mint)",
    });
    const and = await tapeout({
      from: authorE,
      cpu: newCpu.circuits,
      nl: AND_NETLIST,
      nIn: 2,
      nOut: 1,
      label: "e: 2-NAND AND, first tapeout on new CPU",
    });
    expect(
      and.circuitId === 1n && and.burns.length === 1 && and.nandAfter === 0n,
      `id ${and.circuitId}, burns ${stringify(and.burns)}`,
    );
    const composite = await tapeout({
      from: authorE,
      cpu: newCpu.circuits,
      ...parentB,
      label: "e: half adder on new CPU (2 REFs)",
    });
    expect(composite.burns.length === 0, "REF composite burned transistors");
    const raw = [];
    for (let v = 0; v < 4; v += 1)
      raw.push(
        await readCircuit(newCpu.circuits, "eval", [
          composite.circuitId,
          inputVector(v, 2),
        ]),
      );
    expect(
      stringify(raw) === stringify(["0x00", "0x01", "0x01", "0x02"]),
      `eval ${stringify(raw)}`,
    );
    return {
      mintGas: mint.receipt.gasUsed,
      andTapeoutGas: and.gasUsed,
      compositeTapeoutGas: composite.gasUsed,
      andId: and.circuitId,
      compositeId: composite.circuitId,
    };
  },
);

// ---------------------------------------------------------------------------------------------- f
let reverter;
const tx = (nl, nIn, nOut, value = fees.tapeoutFeeCpu0, cpu = XLAYER.cpu0) => ({
  from: reverter,
  to: cpu,
  data: tapeoutData(nl, nIn, nOut),
  value,
});
await check("f-0", "fresh funded address for revert simulations", async () => {
  reverter = await freshFundedAccount("reverter");
  return { reverter };
});
const revertCases = [
  [
    "f-1a",
    "fee 1 wei short",
    () => tx(parentA.nl, 2, 1, fees.tapeoutFeeCpu0 - 1n),
    "tapeout fee",
  ],
  [
    "f-1b",
    "fee 1 wei over",
    () => tx(parentA.nl, 2, 1, fees.tapeoutFeeCpu0 + 1n),
    "tapeout fee",
  ],
  ["f-1c", "no fee", () => tx(parentA.nl, 2, 1, 0n), "tapeout fee"],
  [
    "f-2a",
    "REF pin mismatch (1 input to a 2-input child)",
    () => tx(netlist(ref(XOR.cpu, XOR.id, [2], 1)), 1, 1),
    "REF: pin mismatch",
  ],
  [
    "f-2b",
    "REF pin mismatch (2 outputs from a 1-output child)",
    () => tx(netlist(ref(XOR.cpu, XOR.id, [2, 3], 2)), 2, 2),
    "REF: pin mismatch",
  ],
  [
    "f-3a",
    "REF to a transistors contract",
    () => tx(netlist(ref(CPU0_TRANSISTORS, 1n, [2, 3], 1)), 2, 1),
    "REF: target not a registered CPU",
  ],
  [
    "f-3b",
    "REF to the factory",
    () => tx(netlist(ref(XLAYER.factory, 1n, [2, 3], 1)), 2, 1),
    "REF: target not a registered CPU",
  ],
  [
    "f-3c",
    "REF to an address with no code",
    () => tx(netlist(ref(syntheticAddress("no-code"), 1n, [2, 3], 1)), 2, 1),
    "REF: target not a registered CPU",
  ],
  [
    "f-3d",
    "REF to a missing circuit id",
    () => tx(netlist(ref(XOR.cpu, 1_000_000n, [2, 3], 1)), 2, 1),
    "no circuit",
  ],
  [
    "f-3e",
    "REF input reads its own output",
    () => tx(netlist(ref(XOR.cpu, XOR.id, [2, 4], 1)), 2, 1),
    "REF: future signal",
  ],
  [
    "f-4",
    "NAND reads a future signal",
    () => tx(netlist(nand(2, 4)), 2, 1),
    "NAND: future signal",
  ],
  [
    "f-5",
    "too few signals for outputs",
    () => tx(netlist(nand(2, 3)), 2, 2),
    "too few signals for outputs",
  ],
  ["f-5b", "nOut = 0", () => tx(netlist(nand(2, 3)), 2, 0), "no outputs"],
  [
    "f-5c",
    "nIn above 65,536",
    () => tx(netlist(nand(2, 3)), 65_537, 1),
    "too many pins",
  ],
  ["f-5d", "unknown opcode", () => tx("0x03000002000003", 2, 1), "bad opcode"],
  [
    "f-5e",
    "LATCH d beyond the last signal",
    () => tx(netlist(latch(9)), 0, 1),
    "LATCH d out of range",
  ],
  ["f-5f", "truncated NAND record", () => tx("0x00000002", 2, 1), "Panic"],
];
for (const [id, title, build, reason] of revertCases) {
  await check(id, `revert: ${title} -> ${reason}`, () =>
    expectRevert(build(), reason),
  );
}

await check(
  "f-6",
  'eval on a LATCH circuit reverts "has latch: use step"; step() works',
  async () => {
    const info = await readCircuit(LATCH_CIRCUIT.cpu, "circuitInfo", [
      LATCH_CIRCUIT.id,
    ]);
    expect(info[2] > 0, `nState ${info[2]}`);
    const res = await expectRevert(
      {
        from: reverter,
        to: LATCH_CIRCUIT.cpu,
        data: encodeFunctionData({
          abi: circuitsAbi,
          functionName: "eval",
          args: [LATCH_CIRCUIT.id, "0x"],
        }),
      },
      "has latch: use step",
    );
    const [newState, outputs] = await readCircuit(LATCH_CIRCUIT.cpu, "step", [
      LATCH_CIRCUIT.id,
      "0x",
      "0x",
    ]);
    return {
      circuitInfo: info,
      ...res,
      stepFromZeroState: { newState, outputs },
    };
  },
);

await check(
  "f-7",
  "NAND netlist from an address without transistors -> ERC1155InsufficientBalance",
  async () => {
    const res = await expectRevert(
      tx(AND_NETLIST, 2, 1),
      "ERC1155InsufficientBalance",
    );
    const [sender, balance, needed, tokenId] = res.decoded.args;
    expect(
      sameAddress(sender, reverter) &&
        balance === 0n &&
        needed === 2n &&
        tokenId === NAND_ID,
      `args ${stringify(res.decoded.args)}`,
    );
    return res;
  },
);

await check(
  "f-8",
  "mint reverts: bad id, zero amount, supply cap (CPU #0 is fully minted)",
  async () => {
    const cpu0 = await terms(XLAYER.cpu0);
    const p = await terms(ZERO_PRICE_CPU);
    const badId = await expectRevert(
      {
        from: reverter,
        to: p.transistors,
        data: mintData(2n, 1n),
        value: p.protocolFee,
      },
      "bad id",
    );
    const zero = await expectRevert(
      {
        from: reverter,
        to: p.transistors,
        data: mintData(NAND_ID, 0n),
        value: p.protocolFee,
      },
      "zero",
    );
    const cap = await expectRevert(
      {
        from: reverter,
        to: cpu0.transistors,
        data: mintData(NAND_ID, 1n),
        value: cpu0.protocolFee,
      },
      "supply cap",
    );
    return {
      cpu0SupplyCap: cpu0.supplyCap,
      cpu0Minted: cpu0.minted,
      badId,
      zero,
      cap,
    };
  },
);

await check(
  "f-9",
  'reads of a missing circuit: eval -> "no circuit", ownerOf -> ERC721NonexistentToken',
  async () => {
    const evalMissing = await expectRevert(
      {
        from: reverter,
        to: XLAYER.cpu0,
        data: encodeFunctionData({
          abi: circuitsAbi,
          functionName: "eval",
          args: [1_000_000n, "0x"],
        }),
      },
      "no circuit",
    );
    const ownerMissing = await expectRevert(
      {
        from: reverter,
        to: XLAYER.cpu0,
        data: encodeFunctionData({
          abi: circuitsAbi,
          functionName: "ownerOf",
          args: [1_000_000n],
        }),
      },
      "ERC721NonexistentToken",
    );
    return { evalMissing, ownerMissing };
  },
);

// ---------------------------------------------------------------------------------------------- g
await check(
  "g-1",
  "public RPC dry run of check a: eth_call with a balance state override returns the next circuit id",
  async () => {
    const dryRunner = syntheticAddress("public-dry-run");
    const data = tapeoutData(parentA.nl, 2, 1);
    const override = { [dryRunner]: { balance: toHex(ONE_OKB) } };
    const tapeoutFee = BigInt(
      (
        await rawRpc(PUBLIC_RPC, "eth_call", [
          {
            to: XLAYER.cpu0,
            data: encodeFunctionData({
              abi: circuitsAbi,
              functionName: "TAPEOUT_FEE",
            }),
          },
          "latest",
        ])
      ).result,
    );
    const nextIdRes = await rawRpc(PUBLIC_RPC, "eth_call", [
      {
        to: XLAYER.cpu0,
        data: encodeFunctionData({ abi: circuitsAbi, functionName: "nextId" }),
      },
      "latest",
    ]);
    const publicNextId = BigInt(nextIdRes.result);
    const balance = BigInt(
      (await rawRpc(PUBLIC_RPC, "eth_getBalance", [dryRunner, "latest"]))
        .result,
    );
    const withOverride = await simulate(
      { from: dryRunner, to: XLAYER.cpu0, data, value: tapeoutFee },
      PUBLIC_RPC,
      [override],
    );
    const withoutOverride = await simulate(
      { from: dryRunner, to: XLAYER.cpu0, data, value: tapeoutFee },
      PUBLIC_RPC,
    );
    const estimate = await rawRpc(PUBLIC_RPC, "eth_estimateGas", [
      { from: dryRunner, to: XLAYER.cpu0, data, value: toHex(tapeoutFee) },
      "latest",
      override,
    ]);
    const badFee = await simulate(
      { from: dryRunner, to: XLAYER.cpu0, data, value: tapeoutFee - 1n },
      PUBLIC_RPC,
      [override],
    );
    expect(balance === 0n, `dry-run address has a real balance ${balance}`);
    expect(
      !withOverride.reverted &&
        BigInt(withOverride.result) === publicNextId + 1n,
      `override call: ${stringify(withOverride)}`,
    );
    expect(
      withoutOverride.reverted,
      "call without override unexpectedly succeeded",
    );
    expect(
      badFee.reverted && badFee.decoded.args?.[0] === "tapeout fee",
      `bad-fee dry run: ${stringify(badFee)}`,
    );
    return {
      publicRpc: PUBLIC_RPC,
      dryRunner,
      publicNextId,
      returnedId: BigInt(withOverride.result),
      withoutOverride: withoutOverride.message,
      estimateGasWithOverride: estimate.error
        ? { error: estimate.error.message }
        : BigInt(estimate.result),
      badFeeRevert: badFee.data,
    };
  },
);

// ---------------------------------------------------------------------------------------------- summary
await fork.revert({ id: snapshotId });

const failed = results.filter((r) => !r.pass);
console.log(
  "\nCost at the live gas price",
  `${publicGasPrice} wei (${Number(publicGasPrice) / 1e9} gwei)`,
);
for (const c of costs) {
  console.log(
    `  ${c.label.padEnd(58)} gas ${c.gasUsed.toLocaleString("en-US").padStart(9)}  value ${formatOkb(c.value).padEnd(18)} total ${formatOkb(c.totalAtLiveGasPrice)}`,
  );
}
console.log(
  `\n${results.length - failed.length}/${results.length} checks passed; fork state reverted to snapshot ${snapshotId}`,
);

const jsonOut = argValue("--json");
if (jsonOut)
  writeFileSync(
    jsonOut,
    `${JSON.stringify({ env, fees, results, costs }, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2)}\n`,
  );
process.exitCode = failed.length === 0 ? 0 : 1;
