import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { defineChain, http } from "viem";
import { xLayer } from "viem/chains";

const loadAbi = (name) =>
  JSON.parse(
    readFileSync(new URL(`./abi/${name}.json`, import.meta.url), "utf8"),
  );

export const factoryAbi = loadAbi("factory");
export const circuitsAbi = loadAbi("circuits");
export const transistorsAbi = loadAbi("transistors");

// OpenZeppelin UpgradeableBeacon; selectors 0x5c60da1b and 0x8da5cb5b confirmed with `cast selectors` on the beacon code.
export const beaconAbi = [
  {
    type: "function",
    name: "implementation",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "address" }],
  },
  {
    type: "function",
    name: "owner",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "address" }],
  },
];

// OP Stack GasPriceOracle predeploy (X Layer runs Isthmus, GasPriceOracle version 1.6.0).
export const gasPriceOracleAbi = [
  {
    type: "function",
    name: "getL1Fee",
    stateMutability: "view",
    inputs: [{ type: "bytes" }],
    outputs: [{ type: "uint256" }],
  },
];

export const XLAYER = Object.freeze({
  chainId: 196,
  publicRpc: "https://rpc.xlayer.tech",
  factory: "0x1f09DAeFA827f02CBb40967cc91b259763760761",
  factoryImpl: "0x74956236Ab64eD143933040B4137E8A352e4d17b",
  transistorBeacon: "0x1059Ad62cAbB6a6925bb65aA617300556c60A51B",
  transistorImpl: "0x265bf10faB9ddEC0eE0A649C6B9DB845f1b9a06b",
  circuitBeacon: "0xf70d1ed4f62CF3780157B0b421b7E2F45bD0991C",
  circuitImpl: "0x977f217887E085D298Cb3819cDAD5A0ee35F29B2",
  treasury: "0xEBeceDeA36e598b64E17f8d519EB77441C539F76",
  protocolWallet: "0x571d447f4f24688eC35Ccf07f1D6993655F6aF15",
  owner: "0xB3D85b42A045c1A88D800CAD0F55d2566a4D3138",
  gasPriceOracle: "0x420000000000000000000000000000000000000F",
  cpu0: "0x839bdD6fa7A66416A609A735e11DE5411B98574e",
});

// keccak256 of the runtime code read at X Layer block 73,513,594; see abi/provenance.json.
export const IMPLEMENTATION_CODEHASH = Object.freeze({
  factory: "0x7fb15e83f925e493ef6e84ee3b1021eed994966552add6011184a1fb3ad7fe81",
  transistors:
    "0x7fa762458d81355706c09e46f4286f61d99fee10a832f21c9fa3317b658e17e9",
  circuits:
    "0x7a15c353205e5245f40f5f5524542a982a4bb3b9a28476e4f10845163f941b30",
});

export const EIP1967_IMPLEMENTATION_SLOT =
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
export const EIP1967_ADMIN_SLOT =
  "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103";

export const NAND_ID = 0n;
export const LATCH_ID = 1n;

export const xLayerChain = (rpcUrl) =>
  defineChain({ ...xLayer, rpcUrls: { default: { http: [rpcUrl] } } });

/**
 * HTTP transport that never sends more than one request per `minIntervalMs`, so a scan stays under the
 * public RPC's rate limit; viem retries 429 and 5xx responses with exponential backoff on top of this.
 */
export const pacedTransport = (
  url,
  { minIntervalMs = 150, retryCount = 6, retryDelay = 500 } = {},
) => {
  let nextSlot = 0;
  let requests = 0;
  const fetchFn = async (input, init) => {
    const now = Date.now();
    const wait = Math.max(0, nextSlot - now);
    nextSlot = Math.max(now, nextSlot) + minIntervalMs;
    if (wait > 0) await sleep(wait);
    requests += 1;
    return fetch(input, init);
  };
  return {
    transport: http(url, { fetchFn, retryCount, retryDelay, timeout: 60_000 }),
    requestCount: () => requests,
  };
};

const fixedHex = (value, bytes, label) => {
  const v = BigInt(value);
  if (v < 0n || v >= 1n << BigInt(bytes * 8))
    throw new RangeError(`${label} ${value} does not fit in ${bytes} bytes`);
  return v.toString(16).padStart(bytes * 2, "0");
};

// Netlist records, TAP-02 section 2 and NetlistVM.sol: NAND 00 a:u24 b:u24, LATCH 01 d:u24,
// REF 02 cpu:20 id:u64 nIns:u8 nOut:u8 ins:u24*nIns. Signals: 0 const0, 1 const1, inputs from 2.
export const nand = (a, b) =>
  `00${fixedHex(a, 3, "NAND input")}${fixedHex(b, 3, "NAND input")}`;
export const latch = (d) => `01${fixedHex(d, 3, "LATCH d")}`;
export const ref = (cpu, id, ins, nOut) => {
  if (!/^0x[0-9a-fA-F]{40}$/.test(cpu))
    throw new TypeError(`REF target ${cpu} is not an address`);
  const pins = ins.map((s) => fixedHex(s, 3, "REF input")).join("");
  return `02${cpu.slice(2).toLowerCase()}${fixedHex(id, 8, "REF id")}${fixedHex(ins.length, 1, "REF nIns")}${fixedHex(nOut, 1, "REF nOut")}${pins}`;
};
export const netlist = (...records) => `0x${records.join("")}`;

// Bit packing, TAP-02 section 5: bit i is bit (i mod 8) of byte floor(i / 8).
export const packBits = (bits) => {
  const bytes = new Uint8Array(Math.ceil(bits.length / 8));
  bits.forEach((bit, i) => {
    if (bit) bytes[i >> 3] |= 1 << (i & 7);
  });
  return `0x${Buffer.from(bytes).toString("hex")}`;
};
export const unpackBits = (hex, n) => {
  const bytes = Buffer.from(hex.slice(2), "hex");
  return Array.from({ length: n }, (_, i) =>
    i >> 3 < bytes.length ? (bytes[i >> 3] >> (i & 7)) & 1 : 0,
  );
};
export const inputVector = (value, nIn) =>
  packBits(Array.from({ length: nIn }, (_, i) => (value >> i) & 1));

export const formatOkb = (wei) => {
  const negative = wei < 0n;
  const abs = negative ? -wei : wei;
  const whole = abs / 10n ** 18n;
  const frac = (abs % 10n ** 18n)
    .toString()
    .padStart(18, "0")
    .replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${frac ? `.${frac}` : ""} OKB`;
};

export const sameAddress = (a, b) => a.toLowerCase() === b.toLowerCase();
