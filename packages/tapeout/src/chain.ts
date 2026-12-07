import type { Address, Hex } from "./types";

/**
 * OKLink's X Layer explorer. Every explorer link in the app is built here, so the pattern changes in
 * one place. On 2026-10-19 `curl -sIL` answered 200 with no redirect for /address, /tx and /block
 * under this base (factory 0x1f09…0761, tx 0x4074…9210, block 71026051), and each page's <title>
 * named that address, hash or block. oklink.com/xlayer/… and okx.com/web3/explorer/xlayer/… only
 * reach their pages through 301s.
 */
const EXPLORER_BASE = "https://www.oklink.com/x-layer/evm";

/**
 * X Layer mainnet and the TapeOut deployment on it. Addresses were read live on 2026-10-18
 * (`eth_chainId` = 196; factory implementation 0x7495…d17b, circuit beacon implementation
 * 0x977f…29B2, transistor beacon implementation 0x265b…a06b).
 */
export const X_LAYER = {
  chainId: 196,
  name: "X Layer",
  /** TapeOut processor factory (UUPS proxy). `isCPU` is keyed by a processor's circuits address. */
  factory: "0x1f09DAeFA827f02CBb40967cc91b259763760761",
  multicall3: "0xcA11bde05977b3631167028862bE2a173976CA11",
  /**
   * Public RPCs in order of preference, official first. All four allowed cross-origin requests and
   * capped eth_call at 50M gas on 2026-10-18. tapeout.net/rpc-xlayer is left out: it refuses
   * cross-origin requests.
   */
  rpcUrls: [
    "https://rpc.xlayer.tech",
    "https://xlayerrpc.okx.com",
    "https://xlayer.drpc.org",
    "https://196.rpc.thirdweb.com",
  ],
  explorer: {
    name: "OKLink",
    addressUrl: (address: Address): string =>
      `${EXPLORER_BASE}/address/${address}`,
    txUrl: (hash: Hex): string => `${EXPLORER_BASE}/tx/${hash}`,
    blockUrl: (block: bigint | number): string =>
      `${EXPLORER_BASE}/block/${block}`,
  },
} as const;

/*
 * ABIs hold only entries whose selectors were found in the live implementation bytecode with
 * `cast selectors` and whose return types were confirmed with `cast call` on X Layer (2026-10-18).
 * abi.test.ts holds every entry to scripts/chain-spike/abi/{factory,circuits,transistors}.json,
 * built from that bytecode, and to the selectors and event topics abi/provenance.json found in it.
 */

/** Processor factory, implementation 0x336e9f0f4c3fee7c8c803377e4dea00293f4ae2a since block 75,368,048 (pinned in pins.ts). */
export const factoryAbi = [
  {
    type: "function",
    name: "createCPU",
    stateMutability: "payable",
    inputs: [
      { name: "name", type: "string" },
      { name: "symbol", type: "string" },
      { name: "story", type: "string" },
      { name: "transistorSupply", type: "uint256" },
      { name: "mintPrice", type: "uint256" },
    ],
    outputs: [
      { name: "transistorsAddr", type: "address" },
      { name: "circuitsAddr", type: "address" },
    ],
  },
  {
    type: "function",
    name: "owed",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [],
    outputs: [],
  },
  {
    type: "event",
    name: "CPUCreated",
    inputs: [
      { name: "circuits", type: "address", indexed: true },
      { name: "transistors", type: "address", indexed: true },
      { name: "creator", type: "address", indexed: true },
      { name: "name", type: "string", indexed: false },
      { name: "supply", type: "uint256", indexed: false },
      { name: "mintPrice", type: "uint256", indexed: false },
    ],
    anonymous: false,
  },
  {
    type: "function",
    name: "cpuCount",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "cpuAt",
    stateMutability: "view",
    inputs: [{ name: "i", type: "uint256" }],
    outputs: [{ name: "circuits", type: "address" }],
  },
  {
    type: "function",
    name: "isCPU",
    stateMutability: "view",
    inputs: [{ name: "circuits", type: "address" }],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "deployFee",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "protocolFee",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

/** Circuits (processor) contract, one beacon proxy per CPU; implementation 0x977f217887E085D298Cb3819cDAD5A0ee35F29B2. */
export const circuitsAbi = [
  {
    type: "function",
    name: "circuitInfo",
    stateMutability: "view",
    inputs: [{ name: "id", type: "uint256" }],
    outputs: [
      { name: "nIn", type: "uint32" },
      { name: "nOut", type: "uint32" },
      { name: "nState", type: "uint32" },
      { name: "gateCount", type: "uint32" },
    ],
  },
  {
    type: "function",
    name: "netlist",
    stateMutability: "view",
    inputs: [{ name: "id", type: "uint256" }],
    outputs: [{ name: "", type: "bytes" }],
  },
  {
    type: "function",
    name: "eval",
    stateMutability: "view",
    inputs: [
      { name: "id", type: "uint256" },
      { name: "inputs", type: "bytes" },
    ],
    outputs: [{ name: "", type: "bytes" }],
  },
  {
    type: "function",
    name: "step",
    stateMutability: "view",
    inputs: [
      { name: "id", type: "uint256" },
      { name: "state", type: "bytes" },
      { name: "inputs", type: "bytes" },
    ],
    outputs: [
      { name: "newState", type: "bytes" },
      { name: "outputs", type: "bytes" },
    ],
  },
  {
    type: "function",
    name: "nextId",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "ownerOf",
    stateMutability: "view",
    inputs: [{ name: "tokenId", type: "uint256" }],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "TAPEOUT_FEE",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "transistors",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "name",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "string" }],
  },
  {
    type: "function",
    name: "symbol",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "string" }],
  },
  {
    type: "function",
    name: "tapeout",
    stateMutability: "payable",
    inputs: [
      { name: "nl", type: "bytes" },
      { name: "nIn", type: "uint32" },
      { name: "nOut", type: "uint32" },
    ],
    outputs: [{ name: "id", type: "uint256" }],
  },
  {
    type: "event",
    name: "Transfer",
    inputs: [
      { name: "from", type: "address", indexed: true },
      { name: "to", type: "address", indexed: true },
      { name: "tokenId", type: "uint256", indexed: true },
    ],
    anonymous: false,
  },
  {
    type: "event",
    name: "TapedOut",
    inputs: [
      { name: "circuitId", type: "uint256", indexed: true },
      { name: "author", type: "address", indexed: true },
      { name: "gateCount", type: "uint32", indexed: false },
      { name: "nState", type: "uint32", indexed: false },
    ],
    anonymous: false,
  },
] as const;

/** Transistors (ERC-1155, one per CPU); implementation 0x265bf10faB9ddEC0eE0A649C6B9DB845f1b9a06b. Token ids: NAND() = 0, LATCH() = 1. */
export const transistorsAbi = [
  {
    type: "function",
    name: "mint",
    stateMutability: "payable",
    inputs: [
      { name: "id", type: "uint256" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "mintPrice",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "protocolFee",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "supplyCap",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "minted",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "creator",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [
      { name: "account", type: "address" },
      { name: "id", type: "uint256" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "cpuName",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "string" }],
  },
  {
    type: "function",
    name: "cpuSymbol",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "string" }],
  },
  {
    type: "function",
    name: "NAND",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "LATCH",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "circuits",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "story",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "string" }],
  },
  {
    type: "function",
    name: "owed",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [],
    outputs: [],
  },
  {
    type: "event",
    name: "Minted",
    inputs: [
      { name: "to", type: "address", indexed: true },
      { name: "id", type: "uint256", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
      { name: "paid", type: "uint256", indexed: false },
    ],
    anonymous: false,
  },
  {
    type: "event",
    name: "TransferSingle",
    inputs: [
      { name: "operator", type: "address", indexed: true },
      { name: "from", type: "address", indexed: true },
      { name: "to", type: "address", indexed: true },
      { name: "id", type: "uint256", indexed: false },
      { name: "value", type: "uint256", indexed: false },
    ],
    anonymous: false,
  },
] as const;
