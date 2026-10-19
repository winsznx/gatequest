/**
 * Conformance vectors from TAP-02 ("Circuit Netlist Format and Evaluation
 * Semantics", CC0), file assets/tap-02/vectors.json (format tap-netlist-vectors/1,
 * SHA-256 1a02f5cf991c130a22dc6cc6ee93d0f8fe0720afed081665fa8b8018aefd203b),
 * copied here so the suite runs from a clean checkout. All bit vectors are
 * packed LSB-first (TAP-02 §5). `popcount8` is the on-chain netlist of circuit
 * #3151 on BNB Smart Chain processor 0xb1024b89886B9a34Aa4ff5F31C411D708b20a14C;
 * the others are constructed by the TAP's reference implementation.
 */
import { concatHex } from "./hex";

/** One NAND gate: nIn 2, nOut 1. Rows are [packed input, packed output]. */
export const TAP02_NAND = {
  nIn: 2,
  nOut: 1,
  netlist: "0x00000002000003",
  truthTable: [
    ["0x00", "0x01"],
    ["0x01", "0x01"],
    ["0x02", "0x01"],
    ["0x03", "0x00"],
  ],
} as const;

/** NOT x and the constant 1 (a NAND with signal 0): nIn 1, nOut 2. */
export const TAP02_CONSTANTS = {
  nIn: 1,
  nOut: 2,
  netlist: "0x0000000200000100000000000002",
  truthTable: [
    ["0x00", "0x03"],
    ["0x01", "0x02"],
  ],
} as const;

/** 55 NANDs whose 4 outputs are the population count of the 8 inputs, least significant bit first. */
export const TAP02_POPCOUNT8 = {
  nIn: 8,
  nOut: 4,
  gateCount: 55,
  netlist: concatHex(
    "000000020000030000000200000a0000000300000a0000000b00000c0000000d",
    "0000040000000d00000e0000000400000e0000000f0000100000000a00000e00",
    "0000050000060000000500001300000006000013000000140000150000001600",
    "0007000000160000170000000700001700000018000019000000130000170000",
    "00080000090000000800001c0000000900001c0000001d00001e0000001c0000",
    "1c0000001100001a000000110000210000001a00002100000022000023000000",
    "2400001f000000240000250000001f0000250000002600002700000021000025",
    "0000001200001b0000001200002a0000001b00002a0000002b00002c0000002d",
    "0000200000002d00002e0000002000002e0000002f0000300000002a00002e00",
    "0000290000310000002900003300000031000033000000340000350000003300",
    "00330000003200003700000032000038000000370000380000003900003a0000",
    "003800003800000026000027000000340000350000003900003a000000380000",
    "38",
  ),
} as const;

/** A LATCH whose d refers forward: q' = q XOR en, output q XOR en. Beats run from all-zero state. */
export const TAP02_TOGGLE = {
  nIn: 1,
  nOut: 1,
  nState: 1,
  gateCount: 5,
  netlist: "0x0100000700000003000002000000030000040000000200000400000005000006",
  beats: [
    { state: "0x00", inputs: "0x01", newState: "0x01", outputs: "0x01" },
    { state: "0x01", inputs: "0x01", newState: "0x00", outputs: "0x00" },
    { state: "0x00", inputs: "0x00", newState: "0x00", outputs: "0x00" },
    { state: "0x00", inputs: "0x01", newState: "0x01", outputs: "0x01" },
    { state: "0x01", inputs: "0x00", newState: "0x01", outputs: "0x01" },
    { state: "0x01", inputs: "0x00", newState: "0x01", outputs: "0x01" },
    { state: "0x01", inputs: "0x01", newState: "0x00", outputs: "0x00" },
    { state: "0x00", inputs: "0x01", newState: "0x01", outputs: "0x01" },
  ],
} as const;

/** The placeholder processor the vectors use for REF targets, resolved from their own list. */
export const TAP02_PLACEHOLDER_CPU =
  "0x00000000000000000000000000000000000000aa";

/** LATCH (state bit 0, d = signal 4), REF to TOGGLE as circuit 1 of the placeholder (state bit 1), NAND(3, 4). */
export const TAP02_REF_WITH_STATE = {
  nIn: 1,
  nOut: 1,
  nState: 2,
  gateCount: 7,
  netlist:
    "0x010000040200000000000000000000000000000000000000aa0000000000000001010100000200000003000004",
  beats: [
    { state: "0x00", inputs: "0x01", newState: "0x03", outputs: "0x01" },
    { state: "0x03", inputs: "0x01", newState: "0x00", outputs: "0x01" },
    { state: "0x00", inputs: "0x00", newState: "0x00", outputs: "0x01" },
    { state: "0x00", inputs: "0x01", newState: "0x03", outputs: "0x01" },
    { state: "0x03", inputs: "0x00", newState: "0x03", outputs: "0x00" },
    { state: "0x03", inputs: "0x00", newState: "0x03", outputs: "0x00" },
    { state: "0x03", inputs: "0x01", newState: "0x00", outputs: "0x01" },
    { state: "0x00", inputs: "0x01", newState: "0x03", outputs: "0x01" },
  ],
} as const;

/**
 * Netlists every implementation must reject. `stage` says where: decodeNetlist
 * throws for byte-level faults, checkNetlist reports the rest. `code` is the
 * NetlistIssueCode for the processor's revert reason (TAP-02 §3); `reference`
 * is the reference implementation's message.
 */
export const TAP02_ILL_FORMED = [
  {
    name: "unknown_opcode",
    nIn: 2,
    nOut: 1,
    netlist: "0x03000002000003",
    stage: "decode",
    code: "bad opcode",
    reference: "unknown opcode 0x03 at byte 0",
  },
  {
    name: "truncated_record",
    nIn: 2,
    nOut: 1,
    netlist: "0x0000000200",
    stage: "decode",
    code: "truncated record",
    reference: "truncated record at byte 4",
  },
  {
    name: "nand_forward_reference",
    nIn: 2,
    nOut: 1,
    netlist: "0x0000000200000500000002000003",
    stage: "check",
    code: "NAND: future signal",
    reference: "signal 5 referenced by element at 4 is not available",
  },
  {
    name: "nOut_zero",
    nIn: 2,
    nOut: 0,
    netlist: "0x00000002000003",
    stage: "check",
    code: "no outputs",
    reference: "nIn/nOut out of range",
  },
  {
    name: "output_is_an_input",
    nIn: 1,
    nOut: 1,
    netlist: "0x",
    stage: "check",
    code: "too few signals for outputs",
    reference: "too few signals for outputs",
  },
  {
    name: "more_outputs_than_elements",
    nIn: 2,
    nOut: 2,
    netlist: "0x00000002000003",
    stage: "check",
    code: "too few signals for outputs",
    reference: "too few signals for outputs",
  },
  {
    name: "ref_arity_mismatch",
    nIn: 2,
    nOut: 1,
    netlist:
      "0x0200000000000000000000000000000000000000aa00000000000000010201000002000003",
    stage: "check",
    code: "REF: pin mismatch",
    reference: "REF arity does not match the target circuit",
  },
  {
    name: "ref_target_not_registered",
    nIn: 1,
    nOut: 1,
    netlist:
      "0x0200000000000000000000000000000000000000aa00000000000000090101000002",
    stage: "check",
    code: "REF: unresolved",
    reference: "REF target is not a circuit of a registered processor",
  },
] as const;

/** Lenient input reading on the NAND circuit: what the contracts return for odd byte strings. */
export const TAP02_PACKING_EDGE_CASES = [
  { case: "standard", inputs: "0x03", outputs: "0x00" },
  { case: "padding bits set", inputs: "0xff", outputs: "0x00" },
  { case: "one extra byte", inputs: "0x03aa", outputs: "0x00" },
  { case: "empty (all inputs read as 0)", inputs: "0x", outputs: "0x01" },
  { case: "short: only padding differs", inputs: "0xfc", outputs: "0x01" },
] as const;
