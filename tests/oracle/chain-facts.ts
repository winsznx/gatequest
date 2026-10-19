/**
 * Values read from X Layer mainnet (chainId 196, https://rpc.xlayer.tech) on
 * 2026-10-18 and pinned here as test data. Tests compare local code against
 * them. Product code must never use them in place of a chain read.
 */

export const X_LAYER_CHAIN_ID = 196;

/** TapeOut's own processor, CPU #0 "OnlyTestXLayer", circuit #1. */
export const X_LAYER_XOR_1 = {
  label: "OnlyTestXLayer #1",
  cpu: "0x839bdD6fa7A66416A609A735e11DE5411B98574e",
  id: 1n,
  owner: "0x571d447f4f24688eC35Ccf07f1D6993655F6aF15",
  circuitInfo: { nIn: 2, nOut: 1, nState: 0, gateCount: 4 },
  netlist: "0x00000002000003000000020000040000000300000400000005000006",
  /** eval(1, packedInput) as returned by the chain, one entry per input row. */
  eval: [
    { packedInput: "0x00", packedOutput: "0x00" },
    { packedInput: "0x01", packedOutput: "0x01" },
    { packedInput: "0x02", packedOutput: "0x01" },
    { packedInput: "0x03", packedOutput: "0x00" },
  ],
} as const;
