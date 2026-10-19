import type { Bit } from "./report";

/** The CircuitVerse gate classes the importer lowers to NAND. */
export type GateType =
  | "AndGate"
  | "NandGate"
  | "OrGate"
  | "NorGate"
  | "XorGate"
  | "XnorGate"
  | "NotGate";

export type GateOp = "AND" | "NAND" | "OR" | "NOR" | "XOR" | "XNOR" | "NOT";

export const GATE_OPS: Readonly<Record<GateType, GateOp>> = {
  AndGate: "AND",
  NandGate: "NAND",
  OrGate: "OR",
  NorGate: "NOR",
  XorGate: "XOR",
  XnorGate: "XNOR",
  NotGate: "NOT",
};

export const SUPPORTED_ELEMENT_TYPES: readonly string[] = [
  "Input",
  "Output",
  ...Object.keys(GATE_OPS),
];

/** Annotations have no pins and no logic, and appear in about half of real scopes, so they are skipped with a notice. */
export const ANNOTATION_TYPES: readonly string[] = [
  "Text",
  "Rectangle",
  "Arrow",
  "ImageAnnotation",
];

/** Multi-input gates take 2 to 10 inputs through CircuitVerse's UI (simulator/src/modules.js). */
export const GATE_INPUTS = { min: 2, max: 10 } as const;

/** Node `type` values from CircuitVerse's node.js. */
export const NODE_TYPE = {
  /** A pin that reads its net: gate inputs, Output.inp1. */
  input: 0,
  /** A pin that drives its net: Input.output1, gate outputs. */
  output: 1,
  /** A wire bend or junction that belongs to no element. */
  intermediate: 2,
} as const;

export type Treatment = "supported" | "ignored" | "unsupported";

const SUPPORTED = new Set(SUPPORTED_ELEMENT_TYPES);
const ANNOTATIONS = new Set(ANNOTATION_TYPES);

export function treatmentOf(type: string): Treatment {
  if (SUPPORTED.has(type)) return "supported";
  return ANNOTATIONS.has(type) ? "ignored" : "unsupported";
}

export function isGateType(type: string): type is GateType {
  return Object.hasOwn(GATE_OPS, type);
}

/**
 * CircuitVerse semantics on 1-bit values. XOR and XNOR are parity over all inputs
 * (`result ^= ...` in XorGate.js), not "exactly one input high".
 */
export function evaluateGate(op: GateOp, values: readonly Bit[]): Bit {
  switch (op) {
    case "NOT":
      return values[0] === 1 ? 0 : 1;
    case "AND":
      return values.every((value) => value === 1) ? 1 : 0;
    case "NAND":
      return values.every((value) => value === 1) ? 0 : 1;
    case "OR":
      return values.some((value) => value === 1) ? 1 : 0;
    case "NOR":
      return values.some((value) => value === 1) ? 0 : 1;
    case "XOR":
      return parity(values);
    case "XNOR":
      return parity(values) === 1 ? 0 : 1;
  }
}

/** `"AND GATE" (AndGate[0])`, or just `AndGate[0]` for an unlabeled element. */
export function describeElement(
  type: string,
  index: number,
  label: string | null,
): string {
  const sid = `${type}[${index}]`;
  return label === null ? sid : `"${label}" (${sid})`;
}

const STATEFUL = new Set([
  "TflipFlop",
  "JKflipFlop",
  "SRflipFlop",
  "DflipFlop",
  "Dlatch",
  "Clock",
  "Counter",
  "Rom",
  "RAM",
  "verilogRAM",
  "EEPROM",
  "Random",
  "Stepper",
]);

const BUS_TOOLS = new Set(["Splitter", "BitSelector", "MSB", "LSB"]);

const PREBUILT_BLOCKS = new Set([
  "Adder",
  "ALU",
  "TwoComplement",
  "Multiplexer",
  "Demultiplexer",
  "Decoder",
  "PriorityEncoder",
]);

const CONSTANTS = new Set(["Power", "Ground", "ConstantVal"]);

/** Why an element type is outside the importer's allowlist, as a clause that completes a sentence. */
export function unsupportedReason(type: string): string {
  if (type === "SubCircuit") {
    return "subcircuits aren't flattened, so import the child circuit on its own";
  }
  if (STATEFUL.has(type)) {
    return "it keeps state between clock ticks, and GateQuest imports combinational logic only (no flip-flops, latches, clocks or memory)";
  }
  if (type === "Tunnel") {
    return "tunnels join wires by name without saving a wire, so the importer can't follow them";
  }
  if (BUS_TOOLS.has(type)) {
    return "it splits or picks bits of a multi-bit bus, and GateQuest imports 1-bit signals only";
  }
  if (PREBUILT_BLOCKS.has(type)) {
    return "it's a prebuilt block, and GateQuest imports the basic gates only, so build it from AND, OR, NOT, NAND, NOR, XOR and XNOR gates instead";
  }
  if (CONSTANTS.has(type)) {
    return "constant sources aren't supported yet";
  }
  return "GateQuest imports Input, Output and the basic gates (AND, OR, NOT, NAND, NOR, XOR, XNOR) only";
}

function parity(values: readonly Bit[]): Bit {
  return values.reduce<Bit>((acc, value) => (acc === value ? 0 : 1), 0);
}
