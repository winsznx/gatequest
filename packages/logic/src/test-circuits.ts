import type { Address, Bit } from "@gatequest/tapeout";
import type {
  Circuit,
  CircuitNode,
  ModuleBinding,
  PinRef,
  Wire,
} from "./types";

/** Circuits contract of X Layer CPU #0 ("OnlyTestXLayer"), read live on 2026-10-18. */
export const XOR_CPU: Address = "0x839bdD6fa7A66416A609A735e11DE5411B98574e";

/** netlist(1) on XOR_CPU: four bare NANDs, circuitInfo (2, 1, 0, 4), eval 0,1,1,0. */
export const XOR_NETLIST =
  "0x00000002000003000000020000040000000300000400000005000006";

/** Placeholder processor, as in the TAP-02 vectors. Local fixtures only; not a chain address. */
export const FIXTURE_CPU: Address =
  "0x00000000000000000000000000000000000000aa";

export const XOR_TABLE: Bit[][] = [[0], [1], [1], [0]];
export const AND_TABLE: Bit[][] = [[0], [0], [0], [1]];

export function inputNode(
  id: string,
  index: number,
  label: string,
): CircuitNode {
  return {
    id,
    kind: "INPUT",
    name: slug(label),
    label,
    index,
    position: { x: 0, y: index * 96 },
  };
}

export function outputNode(
  id: string,
  index: number,
  label: string,
): CircuitNode {
  return {
    id,
    kind: "OUTPUT",
    name: slug(label),
    label,
    index,
    position: { x: 480, y: index * 96 },
  };
}

export function nandNode(id: string): CircuitNode {
  return { id, kind: "NAND", position: { x: 240, y: 0 } };
}

export function moduleNode(id: string, module: ModuleBinding): CircuitNode {
  return { id, kind: "MODULE", module, position: { x: 240, y: 0 } };
}

/** wire("w1", "in-a:out", "nand-1:a") */
export function wire(id: string, from: string, to: string): Wire {
  return { id, from: pinRef(from), to: pinRef(to) };
}

export function circuit(nodes: CircuitNode[], wires: Wire[]): Circuit {
  return {
    schemaVersion: 1,
    id: "draft-test",
    name: "Test draft",
    nodes,
    wires,
  };
}

/** Mission 1: NAND(A, B) then NAND(n1, n1). */
export function andCircuit(): Circuit {
  return circuit(
    [
      inputNode("in-a", 0, "Sensor A"),
      inputNode("in-b", 1, "Sensor B"),
      nandNode("nand-1"),
      nandNode("nand-2"),
      outputNode("out", 0, "Gate open"),
    ],
    [
      wire("w1", "in-a:out", "nand-1:a"),
      wire("w2", "in-b:out", "nand-1:b"),
      wire("w3", "nand-1:out", "nand-2:a"),
      wire("w4", "nand-1:out", "nand-2:b"),
      wire("w5", "nand-2:out", "out:in"),
    ],
  );
}

/** Mission 2: the four-NAND XOR, in the same gate order as circuit #1 on XOR_CPU. */
export function xorCircuit(): Circuit {
  return circuit(
    [
      inputNode("in-a", 0, "Sensor A"),
      inputNode("in-b", 1, "Sensor B"),
      nandNode("nand-1"),
      nandNode("nand-2"),
      nandNode("nand-3"),
      nandNode("nand-4"),
      outputNode("out", 0, "Diverter"),
    ],
    [
      wire("w1", "in-a:out", "nand-1:a"),
      wire("w2", "in-b:out", "nand-1:b"),
      wire("w3", "in-a:out", "nand-2:a"),
      wire("w4", "nand-1:out", "nand-2:b"),
      wire("w5", "in-b:out", "nand-3:a"),
      wire("w6", "nand-1:out", "nand-3:b"),
      wire("w7", "nand-2:out", "nand-4:a"),
      wire("w8", "nand-3:out", "nand-4:b"),
      wire("w9", "nand-4:out", "out:in"),
    ],
  );
}

export function xorModule(
  overrides: Partial<ModuleBinding> = {},
): ModuleBinding {
  return {
    chainId: 196,
    cpu: XOR_CPU,
    circuitId: "1",
    nIn: 2,
    nOut: 1,
    label: "XOR",
    inputNames: ["A", "B"],
    outputNames: ["Y"],
    truthTable: XOR_TABLE,
    ...overrides,
  };
}

export function andModule(
  overrides: Partial<ModuleBinding> = {},
): ModuleBinding {
  return {
    chainId: 196,
    cpu: FIXTURE_CPU,
    circuitId: "1",
    nIn: 2,
    nOut: 1,
    label: "AND",
    inputNames: ["A", "B"],
    outputNames: ["Y"],
    truthTable: AND_TABLE,
    ...overrides,
  };
}

export function hexToBytes(hex: string): Uint8Array {
  if (!/^0x(?:[0-9a-fA-F]{2})*$/.test(hex)) {
    throw new TypeError(`Not an even-length 0x hex string: ${hex}`);
  }
  const digits = hex.slice(2);
  return Uint8Array.from({ length: digits.length / 2 }, (_, i) =>
    Number.parseInt(digits.slice(i * 2, i * 2 + 2), 16),
  );
}

function pinRef(spec: string): PinRef {
  const split = spec.lastIndexOf(":");
  return { node: spec.slice(0, split), pin: spec.slice(split + 1) };
}

function slug(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, "-");
}
