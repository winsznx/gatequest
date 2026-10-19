#!/usr/bin/env node
// Read-only snapshot of the TapeOut deployment on X Layer mainnet: proxy and beacon wiring, fees for every
// CPU, and a search for small combinational circuits (AND, XOR, ...) that GateQuest can REF.
// It only issues eth_chainId, eth_blockNumber, eth_getBlockByNumber, eth_getStorageAt, eth_getCode,
// eth_gasPrice and eth_call (through Multicall3), paced to at most ~6 requests per second.
//
//   node live-reads.mjs [--out <file.json>] [--block <number>]
//   XLAYER_RPC overrides the endpoint (default https://rpc.xlayer.tech).

import { writeFileSync } from "node:fs";
import { createPublicClient, encodeFunctionData, keccak256 } from "viem";
import {
  beaconAbi,
  circuitsAbi,
  EIP1967_ADMIN_SLOT,
  EIP1967_IMPLEMENTATION_SLOT,
  factoryAbi,
  formatOkb,
  gasPriceOracleAbi,
  IMPLEMENTATION_CODEHASH,
  inputVector,
  netlist,
  pacedTransport,
  ref,
  sameAddress,
  transistorsAbi,
  unpackBits,
  XLAYER,
  xLayerChain,
} from "./tapeout-lib.mjs";

const MAX_IDS_PER_CPU = 64;
const MAX_ANDS_DETAILED = 24;

const argValue = (flag) => {
  const i = process.argv.indexOf(flag);
  return i === -1 ? undefined : process.argv[i + 1];
};

const rpcUrl = process.env.XLAYER_RPC ?? XLAYER.publicRpc;
const { transport, requestCount } = pacedTransport(rpcUrl, {
  minIntervalMs: 160,
});
const client = createPublicClient({ chain: xLayerChain(rpcUrl), transport });

const chainId = await client.getChainId();
if (chainId !== XLAYER.chainId)
  throw new Error(`expected chain ${XLAYER.chainId}, got ${chainId}`);
const blockNumber = argValue("--block")
  ? BigInt(argValue("--block"))
  : (await client.getBlockNumber()) - 2n;
const block = await client.getBlock({ blockNumber });

const multicall = async (contracts, chunk = 150) => {
  const results = [];
  for (let i = 0; i < contracts.length; i += chunk) {
    const part = contracts.slice(i, i + chunk);
    results.push(
      ...(await client.multicall({
        contracts: part,
        allowFailure: true,
        blockNumber,
        batchSize: 0,
      })),
    );
  }
  return results;
};
const value = (r) =>
  r.status === "success"
    ? r.result
    : { error: r.error?.shortMessage ?? String(r.error) };
const call = (address, abi, functionName, args = []) => ({
  address,
  abi,
  functionName,
  args,
});

const addressFromSlot = (word) => `0x${word.slice(-40)}`;
const codeInfo = async (address) => {
  const code = await client.getCode({ address, blockNumber });
  return {
    address,
    bytes: code ? (code.length - 2) / 2 : 0,
    keccak: code ? keccak256(code) : null,
  };
};

// 1. Proxy, beacons, owner and seal state.
const [implSlot, adminSlot] = await Promise.all([
  client.getStorageAt({
    address: XLAYER.factory,
    slot: EIP1967_IMPLEMENTATION_SLOT,
    blockNumber,
  }),
  client.getStorageAt({
    address: XLAYER.factory,
    slot: EIP1967_ADMIN_SLOT,
    blockNumber,
  }),
]);
const factoryFns = [
  "owner",
  "isSealed",
  "deployFee",
  "protocolFee",
  "protocolWallet",
  "transistorBeacon",
  "circuitBeacon",
  "cpuCount",
];
const factoryRes = await multicall(
  factoryFns.map((fn) => call(XLAYER.factory, factoryAbi, fn)),
);
const factoryView = Object.fromEntries(
  factoryFns.map((fn, i) => [fn, value(factoryRes[i])]),
);
const beaconRes = await multicall([
  call(factoryView.transistorBeacon, beaconAbi, "implementation"),
  call(factoryView.transistorBeacon, beaconAbi, "owner"),
  call(factoryView.circuitBeacon, beaconAbi, "implementation"),
  call(factoryView.circuitBeacon, beaconAbi, "owner"),
]);
const wiring = {
  factoryProxy: XLAYER.factory,
  factoryImplementationSlot: addressFromSlot(implSlot),
  factoryAdminSlot: adminSlot,
  transistorBeacon: {
    address: factoryView.transistorBeacon,
    implementation: value(beaconRes[0]),
    owner: value(beaconRes[1]),
  },
  circuitBeacon: {
    address: factoryView.circuitBeacon,
    implementation: value(beaconRes[2]),
    owner: value(beaconRes[3]),
  },
};
const code = {
  factoryImpl: await codeInfo(wiring.factoryImplementationSlot),
  transistorImpl: await codeInfo(wiring.transistorBeacon.implementation),
  circuitImpl: await codeInfo(wiring.circuitBeacon.implementation),
  cpu0Proxy: await codeInfo(XLAYER.cpu0),
};
const pins = {
  factoryImplMatchesSpec: sameAddress(
    wiring.factoryImplementationSlot,
    XLAYER.factoryImpl,
  ),
  transistorImplMatchesSpec: sameAddress(
    wiring.transistorBeacon.implementation,
    XLAYER.transistorImpl,
  ),
  circuitImplMatchesSpec: sameAddress(
    wiring.circuitBeacon.implementation,
    XLAYER.circuitImpl,
  ),
  factoryCodehashMatchesAbiProvenance:
    code.factoryImpl.keccak === IMPLEMENTATION_CODEHASH.factory,
  transistorCodehashMatchesAbiProvenance:
    code.transistorImpl.keccak === IMPLEMENTATION_CODEHASH.transistors,
  circuitCodehashMatchesAbiProvenance:
    code.circuitImpl.keccak === IMPLEMENTATION_CODEHASH.circuits,
};

// 2. Every CPU: circuits address, transistors address, fee constants, mint terms.
const cpuCount = Number(factoryView.cpuCount);
const cpuAt = await multicall(
  Array.from({ length: cpuCount }, (_, i) =>
    call(XLAYER.factory, factoryAbi, "cpuAt", [BigInt(i)]),
  ),
);
const circuitsFns = [
  "transistors",
  "nextId",
  "TAPEOUT_FEE",
  "TREASURY",
  "name",
  "factory",
];
const circuitsRes = await multicall(
  cpuAt.flatMap((r) =>
    circuitsFns.map((fn) => call(r.result, circuitsAbi, fn)),
  ),
);
const transistorFns = [
  "mintPrice",
  "protocolFee",
  "supplyCap",
  "minted",
  "creator",
  "circuits",
];
const cpus = cpuAt.map((r, i) => {
  const view = Object.fromEntries(
    circuitsFns.map((fn, j) => [
      fn,
      value(circuitsRes[i * circuitsFns.length + j]),
    ]),
  );
  return { index: i, circuits: r.result, ...view };
});
const transistorRes = await multicall(
  cpus.flatMap((c) =>
    transistorFns.map((fn) => call(c.transistors, transistorsAbi, fn)),
  ),
);
cpus.forEach((c, i) => {
  c.terms = Object.fromEntries(
    transistorFns.map((fn, j) => [
      fn,
      value(transistorRes[i * transistorFns.length + j]),
    ]),
  );
});

const tally = (values) => {
  const counts = new Map();
  for (const v of values)
    counts.set(String(v), (counts.get(String(v)) ?? 0) + 1);
  return [...counts].map(([value, count]) => ({ value, count }));
};
const mintPrices = cpus
  .map((c) => c.terms.mintPrice)
  .filter((v) => typeof v === "bigint");
const feeSummary = {
  deployFee: factoryView.deployFee,
  factoryProtocolFee: factoryView.protocolFee,
  tapeoutFeeValues: tally(cpus.map((c) => c.TAPEOUT_FEE)),
  treasuryValues: tally(cpus.map((c) => c.TREASURY)),
  perCpuProtocolFeeValues: tally(cpus.map((c) => c.terms.protocolFee)),
  cpusWithZeroMintPrice: cpus
    .filter((c) => c.terms.mintPrice === 0n)
    .map((c) => c.index),
  mintPriceMinNonZero: mintPrices
    .filter((v) => v > 0n)
    .reduce((a, b) => (a < b ? a : b), mintPrices.find((v) => v > 0n) ?? 0n),
  mintPriceMax: mintPrices.reduce((a, b) => (a > b ? a : b), 0n),
  cpusWithSupplyLeft: cpus.filter((c) => c.terms.minted < c.terms.supplyCap)
    .length,
  cpusFactoryMismatch: cpus
    .filter((c) => !sameAddress(c.factory, XLAYER.factory))
    .map((c) => c.index),
  cpusTransistorsBacklinkMismatch: cpus
    .filter((c) => !sameAddress(c.terms.circuits, c.circuits))
    .map((c) => c.index),
  totalCircuits: cpus.reduce((n, c) => n + Number(c.nextId), 0),
};
const zeroMintPriceCpus = cpus
  .filter((c) => c.terms.mintPrice === 0n)
  .map((c) => ({
    index: c.index,
    circuits: c.circuits,
    transistors: c.transistors,
    name: c.name,
    supplyCap: c.terms.supplyCap,
    minted: c.terms.minted,
    creator: c.terms.creator,
  }));
const pick = (c) => ({
  index: c.index,
  circuits: c.circuits,
  transistors: c.transistors,
  name: c.name,
  TAPEOUT_FEE: c.TAPEOUT_FEE,
  nextId: c.nextId,
  ...c.terms,
});
const sampleIndexes = [
  ...new Set([0, 1, Math.floor(cpuCount / 2), cpuCount - 1]),
];
const sampleCpus = sampleIndexes.map((i) => pick(cpus[i]));

// 3. Small combinational circuits: classify every 2-in/1-out circuit among the first ids of every CPU.
const infoTargets = cpus.flatMap((c) =>
  Array.from(
    { length: Math.min(Number(c.nextId), MAX_IDS_PER_CPU) },
    (_, k) => ({ cpu: c, id: BigInt(k + 1) }),
  ),
);
const infos = await multicall(
  infoTargets.map((t) =>
    call(t.cpu.circuits, circuitsAbi, "circuitInfo", [t.id]),
  ),
  200,
);
const sequential = [];
const twoInOne = [];
infoTargets.forEach((t, i) => {
  if (infos[i].status !== "success") return;
  const [nIn, nOut, nState, gateCount] = infos[i].result;
  if (nState > 0 && sequential.length < 12)
    sequential.push({
      cpuIndex: t.cpu.index,
      cpu: t.cpu.circuits,
      id: t.id,
      nIn,
      nOut,
      nState,
      gateCount,
    });
  if (nIn === 2 && nOut === 1 && nState === 0)
    twoInOne.push({
      cpuIndex: t.cpu.index,
      cpu: t.cpu.circuits,
      id: t.id,
      gateCount,
    });
});
const evals = await multicall(
  twoInOne.flatMap((c) =>
    [0, 1, 2, 3].map((v) =>
      call(c.cpu, circuitsAbi, "eval", [c.id, inputVector(v, 2)]),
    ),
  ),
  120,
);
const NAMES = {
  "0001": "AND",
  "0110": "XOR",
  "0111": "OR",
  1110: "NAND",
  1000: "NOR",
  1001: "XNOR",
  "0000": "ZERO",
  1111: "ONE",
};
twoInOne.forEach((c, i) => {
  const rows = evals.slice(i * 4, i * 4 + 4);
  c.truthTable = rows.every((r) => r.status === "success")
    ? rows.map((r) => unpackBits(r.result, 1)[0]).join("")
    : null;
  c.function = c.truthTable
    ? (NAMES[c.truthTable] ?? `f${c.truthTable}`)
    : "eval failed";
});
const ands = twoInOne
  .filter((c) => c.function === "AND")
  .sort((a, b) => a.gateCount - b.gateCount)
  .slice(0, MAX_ANDS_DETAILED);
const andDetail = await multicall(
  ands.flatMap((c) => [
    call(c.cpu, circuitsAbi, "ownerOf", [c.id]),
    call(c.cpu, circuitsAbi, "netlist", [c.id]),
  ]),
);
ands.forEach((c, i) => {
  c.owner = value(andDetail[i * 2]);
  c.netlist = value(andDetail[i * 2 + 1]);
  c.cpuCreator = cpus[c.cpuIndex].terms.creator;
  c.cpuName = cpus[c.cpuIndex].name;
  c.cpuTerms = cpus[c.cpuIndex].terms;
});
const xorChild = await multicall([
  call(XLAYER.cpu0, circuitsAbi, "circuitInfo", [1n]),
  call(XLAYER.cpu0, circuitsAbi, "netlist", [1n]),
  call(XLAYER.cpu0, circuitsAbi, "ownerOf", [1n]),
  ...[0, 1, 2, 3].map((v) =>
    call(XLAYER.cpu0, circuitsAbi, "eval", [1n, inputVector(v, 2)]),
  ),
]);

// 4. Gas price and the OP Stack L1 data fee for the planned REF-only tapeout.
const parentNetlist = netlist(ref(XLAYER.cpu0, 1n, [2, 3], 1));
const tapeoutData = encodeFunctionData({
  abi: circuitsAbi,
  functionName: "tapeout",
  args: [parentNetlist, 2, 1],
});
const [gasPrice, l1Fee] = await Promise.all([
  client.getGasPrice(),
  client.readContract({
    address: XLAYER.gasPriceOracle,
    abi: gasPriceOracleAbi,
    functionName: "getL1Fee",
    args: [tapeoutData],
    blockNumber,
  }),
]);

const report = {
  rpcUrl,
  chainId,
  blockNumber,
  blockTimestamp: new Date(Number(block.timestamp) * 1000).toISOString(),
  baseFeePerGas: block.baseFeePerGas,
  gasPrice,
  wiring,
  factory: factoryView,
  code,
  pins,
  feeSummary,
  sampleCpus,
  zeroMintPriceCpus,
  scan: {
    maxIdsPerCpu: MAX_IDS_PER_CPU,
    circuitInfoCalls: infoTargets.length,
    twoInOneCombinational: twoInOne.length,
    functions: tally(twoInOne.map((c) => c.function)),
    ands,
    sequentialSamples: sequential,
  },
  xorChild: {
    cpu: XLAYER.cpu0,
    id: 1n,
    circuitInfo: value(xorChild[0]),
    netlist: value(xorChild[1]),
    owner: value(xorChild[2]),
    eval: xorChild.slice(3).map(value),
  },
  plannedRefOnlyTapeout: {
    netlist: parentNetlist,
    calldata: tapeoutData,
    calldataBytes: (tapeoutData.length - 2) / 2,
    l1FeeWei: l1Fee,
  },
  rpcRequests: requestCount(),
};

const json = JSON.stringify(
  report,
  (_, v) => (typeof v === "bigint" ? v.toString() : v),
  2,
);
const out = argValue("--out");
if (out) writeFileSync(out, `${json}\n`);
else process.stdout.write(`${json}\n`);

console.error(
  [
    `block ${blockNumber} (${report.blockTimestamp}), gasPrice ${gasPrice} wei, ${requestCount()} RPC requests`,
    `factory impl ${wiring.factoryImplementationSlot}, owner ${factoryView.owner}, isSealed ${factoryView.isSealed}`,
    `deployFee ${formatOkb(factoryView.deployFee)}, protocolFee ${formatOkb(factoryView.protocolFee)}, CPUs ${cpuCount}, circuits ${feeSummary.totalCircuits}`,
    `TAPEOUT_FEE values ${JSON.stringify(feeSummary.tapeoutFeeValues)}`,
    `zero-mintPrice CPUs ${feeSummary.cpusWithZeroMintPrice.length}, 2-in/1-out combinational ${twoInOne.length}, ANDs ${ands.length}`,
    `pins ${JSON.stringify(pins)}`,
  ].join("\n"),
);
