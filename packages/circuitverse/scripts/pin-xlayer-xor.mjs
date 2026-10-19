#!/usr/bin/env node
// Pins the netlist of TapeOut circuit #1 on processor 0x839bdD6fa7A66416A609A735e11DE5411B98574e
// (X Layer, chain 196) for the importer's byte-identity test. Every value in the output comes from
// read-only JSON-RPC calls made by this script: eth_chainId, eth_blockNumber, eth_getBlockByNumber
// and two eth_call reads pinned to one block. Nothing is signed or broadcast.
//
//   node packages/circuitverse/scripts/pin-xlayer-xor.mjs [--rpc <url>] [--out <file>]

import { writeFileSync } from "node:fs";

const X_LAYER_CHAIN_ID = 196;
const CPU = "0x839bdD6fa7A66416A609A735e11DE5411B98574e";
const CIRCUIT_ID = 1n;
// Function selectors, checkable with `cast sig "netlist(uint256)"` and `cast sig "circuitInfo(uint256)"`.
const NETLIST_SELECTOR = "0x3fc4be56";
const CIRCUIT_INFO_SELECTOR = "0x084d60f1";
// Two blocks behind the head, so the pinned block is not one a reorg could replace.
const CONFIRMATIONS = 2n;

const argValue = (flag) => {
  const at = process.argv.indexOf(flag);
  return at === -1 ? undefined : process.argv[at + 1];
};
const rpcUrl = argValue("--rpc") ?? "https://rpc.xlayer.tech";
const outPath =
  argValue("--out") ??
  new URL("../src/fixtures/xlayer-xor-netlist.json", import.meta.url);

let requestId = 0;
async function rpc(method, params) {
  requestId += 1;
  const response = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    throw new Error(`${method}: HTTP ${response.status} from ${rpcUrl}`);
  }
  const body = await response.json();
  if (body.error) {
    throw new Error(`${method}: ${JSON.stringify(body.error)}`);
  }
  return body.result;
}

const word = (value) => value.toString(16).padStart(64, "0");

function decodeBytes(result) {
  const data = result.slice(2);
  const offset = Number(BigInt(`0x${data.slice(0, 64)}`)) * 2;
  const length = Number(BigInt(`0x${data.slice(offset, offset + 64)}`)) * 2;
  const body = data.slice(offset + 64, offset + 64 + length);
  if (body.length !== length) throw new Error("netlist return data is short");
  return `0x${body}`;
}

function decodeWords(result, count) {
  const data = result.slice(2);
  if (data.length < count * 64) {
    throw new Error("circuitInfo return data is short");
  }
  return Array.from({ length: count }, (_, i) =>
    Number(BigInt(`0x${data.slice(i * 64, (i + 1) * 64)}`)),
  );
}

const chainId = Number(BigInt(await rpc("eth_chainId", [])));
if (chainId !== X_LAYER_CHAIN_ID) {
  throw new Error(
    `expected chain ${X_LAYER_CHAIN_ID}, ${rpcUrl} reports ${chainId}`,
  );
}
const head = BigInt(await rpc("eth_blockNumber", []));
const blockNumber = head - CONFIRMATIONS;
const blockTag = `0x${blockNumber.toString(16)}`;
const block = await rpc("eth_getBlockByNumber", [blockTag, false]);
if (block === null) throw new Error(`block ${blockNumber} not found`);

const netlistCall = `${NETLIST_SELECTOR}${word(CIRCUIT_ID)}`;
const infoCall = `${CIRCUIT_INFO_SELECTOR}${word(CIRCUIT_ID)}`;
const netlistResult = await rpc("eth_call", [
  { to: CPU, data: netlistCall },
  blockTag,
]);
const infoResult = await rpc("eth_call", [
  { to: CPU, data: infoCall },
  blockTag,
]);
const [nIn, nOut, nState, gateCount] = decodeWords(infoResult, 4);

const pinned = {
  format: "gatequest-chain-pin/1",
  statement:
    "Written by packages/circuitverse/scripts/pin-xlayer-xor.mjs from read-only JSON-RPC responses. Both eth_call reads ran at the block below.",
  command: "node packages/circuitverse/scripts/pin-xlayer-xor.mjs",
  chainId,
  rpcUrl,
  block: {
    number: Number(blockNumber),
    hash: block.hash,
    timestamp: Number(BigInt(block.timestamp)),
  },
  readAt: new Date().toISOString(),
  cpu: CPU,
  circuitId: Number(CIRCUIT_ID),
  calls: [
    {
      function: "netlist(uint256)",
      calldata: netlistCall,
      result: netlistResult,
    },
    {
      function: "circuitInfo(uint256)",
      calldata: infoCall,
      result: infoResult,
    },
  ],
  netlist: decodeBytes(netlistResult),
  circuitInfo: { nIn, nOut, nState, gateCount },
};

writeFileSync(outPath, `${JSON.stringify(pinned, null, 2)}\n`);
console.log(
  `pinned netlist(${CIRCUIT_ID}) = ${pinned.netlist} at block ${pinned.block.number} (${rpcUrl})`,
);
