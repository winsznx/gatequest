/**
 * latch-step.mjs: reads a LATCH circuit on X Layer and compares TapeOut's `step` with the local
 * TAP-02 beat for every (state, inputs) row, at one pinned block. Read-only: eth_blockNumber,
 * eth_getBlockByNumber and eth_call to a public RPC. Writes evidence/chain/latch-step-<UTC>.json.
 *
 *   node scripts/chain-spike/latch-step.mjs [--cpu <circuits address>] [--id <circuit id>]
 *
 * Defaults to circuit #2 on "Remembrance Seal" (CPU #183), the reference for the beacon mission.
 */
import { parseArgs } from "node:util";
import { writeRepoFile } from "../../packages/content/scripts/chain-rpc.mjs";
import { registerWorkspaceTypeScript } from "../../packages/content/scripts/workspace-typescript.mjs";

registerWorkspaceTypeScript();
const viem = await import("viem");
const tapeout = await import("../../packages/tapeout/src/index.ts");

const { values } = parseArgs({
  options: {
    cpu: {
      type: "string",
      default: "0x0DBa1BcB8Abdc1BE2A0a2F9d9DDc745f32297239",
    },
    id: { type: "string", default: "2" },
    rpc: { type: "string", default: "https://rpc.xlayer.tech" },
  },
});
const cpu = viem.getAddress(values.cpu);
const id = BigInt(values.id);
const client = viem.createPublicClient({
  transport: viem.http(values.rpc, { retryCount: 3 }),
});

const block = await client.getBlock({ blockTag: "latest" });
const read = (functionName, args) =>
  client.readContract({
    address: cpu,
    abi: tapeout.circuitsAbi,
    functionName,
    args,
    blockNumber: block.number,
  });

const [nIn, nOut, nState, gateCount] = await read("circuitInfo", [id]);
const netlistHex = await read("netlist", [id]);
const owner = await read("ownerOf", [id]);
const netlist = {
  nIn: Number(nIn),
  nOut: Number(nOut),
  elements: tapeout.decodeNetlist(viem.hexToBytes(netlistHex), Number(nIn)),
};
if (netlist.elements.some((element) => element.op === "REF")) {
  throw new Error("this check covers circuits without REF only");
}

const rows = [];
for (let state = 0; state < 2 ** Number(nState); state++) {
  for (let input = 0; input < 2 ** Number(nIn); input++) {
    const stateBits = tapeout.indexToBits(state, Number(nState));
    const inputBits = tapeout.indexToBits(input, Number(nIn));
    const started = performance.now();
    const [chainState, chainOutputs] = await read("step", [
      id,
      tapeout.packBits(stateBits),
      tapeout.packBits(inputBits),
    ]);
    const ms = Math.round(performance.now() - started);
    const local = tapeout.beat(netlist, stateBits, inputBits, () => null);
    const chain = {
      newState: tapeout.unpackBits(viem.hexToBytes(chainState), Number(nState)),
      outputs: tapeout.unpackBits(viem.hexToBytes(chainOutputs), Number(nOut)),
    };
    const match =
      chain.newState.join("") === local.newState.join("") &&
      chain.outputs.join("") === local.outputs.join("");
    rows.push({
      state: stateBits,
      inputs: inputBits,
      chain,
      local: { newState: local.newState, outputs: local.outputs },
      match,
      ms,
    });
  }
}

const evidence = {
  script: "scripts/chain-spike/latch-step.mjs",
  network: "X Layer mainnet (chain 196)",
  rpc: values.rpc,
  readAt: new Date().toISOString(),
  block: { number: block.number.toString(), hash: block.hash },
  circuit: {
    cpu,
    id: id.toString(),
    owner,
    nIn: Number(nIn),
    nOut: Number(nOut),
    nState: Number(nState),
    gateCount: Number(gateCount),
    netlist: netlistHex,
  },
  matched: rows.filter((row) => row.match).length,
  rows: rows.length,
  table: rows,
};
const stamp = evidence.readAt.replace(/\.\d+Z$/, "Z").replaceAll(":", "-");
const file = await writeRepoFile(
  `evidence/chain/latch-step-${stamp}.json`,
  `${JSON.stringify(evidence, null, 2)}\n`,
);
console.log(
  `${evidence.matched}/${evidence.rows} rows match at block ${block.number}; wrote ${file}`,
);
if (evidence.matched !== evidence.rows) process.exitCode = 1;
