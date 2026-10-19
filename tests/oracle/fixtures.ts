/**
 * Hand-built circuit graphs with the Boolean function each one computes.
 * Node ids, wires and node order are spelled out here rather than produced by
 * editor commands, so the fixtures do not depend on the code under test.
 */
import type { Bit, BooleanFunction } from "./boolean-oracle";
import {
  and,
  defineFunction,
  nand,
  not,
  ORACLE,
  unpackLsbFirst,
  xor,
} from "./boolean-oracle";
import { X_LAYER_CHAIN_ID, X_LAYER_XOR_1 } from "./chain-facts";
import { hexToBytes } from "./hex";
import type { ChildNetlist } from "./netlist-interpreter";
import type {
  Circuit,
  CircuitNode,
  CircuitResolver,
  Element,
  ModuleBinding,
  PinRef,
  Wire,
} from "./subjects";

export interface FixtureChild extends ChildNetlist {
  /** Decoded by hand from `bytes`, so resolving a REF does not rely on the decoder under test. */
  elements: Element[];
  source: string;
}

export interface OracleFixture {
  name: string;
  description: string;
  circuit: Circuit;
  /** What the circuit actually computes. */
  computes: BooleanFunction;
  /** The mission it is meant to solve; differs from `computes` only for deliberately wrong circuits. */
  intended: BooleanFunction;
  /** Published circuits that its MODULE nodes compile to REF records of. */
  children: readonly FixtureChild[];
}

interface CircuitSketch {
  input(name: string): PinRef;
  nand(a: PinRef, b: PinRef): PinRef;
  not(a: PinRef): PinRef;
  module(
    binding: ModuleBinding,
    inputs: readonly PinRef[],
  ): (output: number) => PinRef;
  output(name: string, source: PinRef): void;
}

function sketchCircuit(
  id: string,
  name: string,
  draw: (g: CircuitSketch) => void,
): Circuit {
  const nodes: CircuitNode[] = [];
  const wires: Wire[] = [];
  const counts = { input: 0, output: 0, nand: 0, module: 0 };
  const connect = (from: PinRef, to: PinRef): void => {
    wires.push({ id: `w-${wires.length + 1}`, from, to });
  };

  const sketch: CircuitSketch = {
    input(inputName) {
      const index = counts.input;
      counts.input += 1;
      const nodeId = `input-${index + 1}`;
      nodes.push({
        id: nodeId,
        kind: "INPUT",
        name: inputName,
        label: `Sensor ${inputName}`,
        index,
        position: { x: 0, y: 96 * index },
      });
      return { node: nodeId, pin: "out" };
    },
    nand(a, b) {
      counts.nand += 1;
      const nodeId = `nand-${counts.nand}`;
      nodes.push({
        id: nodeId,
        kind: "NAND",
        position: { x: 96 + 48 * counts.nand, y: 32 * counts.nand },
      });
      connect(a, { node: nodeId, pin: "a" });
      connect(b, { node: nodeId, pin: "b" });
      return { node: nodeId, pin: "out" };
    },
    not(a) {
      return sketch.nand(a, a);
    },
    module(binding, inputs) {
      if (inputs.length !== binding.nIn) {
        throw new RangeError(
          `${binding.label} takes ${binding.nIn} inputs, got ${inputs.length}`,
        );
      }
      counts.module += 1;
      const nodeId = `module-${counts.module}`;
      nodes.push({
        id: nodeId,
        kind: "MODULE",
        module: binding,
        position: { x: 320, y: 160 * counts.module },
      });
      inputs.forEach((source, pin) => {
        connect(source, { node: nodeId, pin: `i${pin}` });
      });
      return (output) => {
        if (!Number.isInteger(output) || output < 0 || output >= binding.nOut) {
          throw new RangeError(`${binding.label} has no output ${output}`);
        }
        return { node: nodeId, pin: `o${output}` };
      };
    },
    output(outputName, source) {
      const index = counts.output;
      counts.output += 1;
      const nodeId = `output-${index + 1}`;
      nodes.push({
        id: nodeId,
        kind: "OUTPUT",
        name: outputName,
        label: `Lamp ${outputName}`,
        index,
        position: { x: 640, y: 96 * index },
      });
      connect(source, { node: nodeId, pin: "in" });
    },
  };

  draw(sketch);
  return { schemaVersion: 1, id, name, nodes, wires };
}

function validFixture(
  name: string,
  description: string,
  computes: BooleanFunction,
  draw: (g: CircuitSketch) => void,
  children: readonly FixtureChild[] = [],
): OracleFixture {
  return {
    name,
    description,
    circuit: sketchCircuit(`fixture-${name}`, name, draw),
    computes,
    intended: computes,
    children,
  };
}

/**
 * X Layer XOR #1 decoded by hand from its netlist bytes (nIn = 2, so element
 * signals start at 4): s4 = NAND(A, B), s5 = NAND(A, s4), s6 = NAND(B, s4),
 * s7 = NAND(s5, s6), which is A XOR B on the last signal.
 */
export const XOR_1_CHILD: FixtureChild = {
  cpu: X_LAYER_XOR_1.cpu,
  id: X_LAYER_XOR_1.id,
  nIn: X_LAYER_XOR_1.circuitInfo.nIn,
  nOut: X_LAYER_XOR_1.circuitInfo.nOut,
  bytes: hexToBytes(X_LAYER_XOR_1.netlist),
  elements: [
    { op: "NAND", a: 2, b: 3 },
    { op: "NAND", a: 2, b: 4 },
    { op: "NAND", a: 3, b: 4 },
    { op: "NAND", a: 5, b: 6 },
  ],
  source: `X Layer ${X_LAYER_XOR_1.label} (${X_LAYER_XOR_1.cpu} #${X_LAYER_XOR_1.id}), netlist read on 2026-10-18`,
};

/** A module binding as the editor would hold it, with the truth table cached from chain eval reads. */
export const XOR_1_BINDING: ModuleBinding = {
  chainId: X_LAYER_CHAIN_ID,
  cpu: X_LAYER_XOR_1.cpu,
  circuitId: X_LAYER_XOR_1.id.toString(),
  nIn: 2,
  nOut: 1,
  label: "XOR · OnlyTestXLayer #1",
  inputNames: ["A", "B"],
  outputNames: ["Y"],
  truthTable: X_LAYER_XOR_1.eval.map((row): Bit[] =>
    unpackLsbFirst(row.packedOutput, 1),
  ),
};

export const AND_NAND_ONLY = validFixture(
  "and-nand-only",
  "AND as NOT(NAND(A, B)): two NANDs.",
  ORACLE.AND,
  (g) => {
    const a = g.input("A");
    const b = g.input("B");
    g.output("Y", g.not(g.nand(a, b)));
  },
);

export const AND_ALTERNATIVE = validFixture(
  "and-alternative",
  "AND from two separate NAND(A, B) gates with swapped pins, plus an unused gate listed first that must not be published.",
  ORACLE.AND,
  (g) => {
    const a = g.input("A");
    const b = g.input("B");
    g.nand(a, a);
    const left = g.nand(a, b);
    const right = g.nand(b, a);
    g.output("Y", g.nand(left, right));
  },
);

export const OR_THREE_NAND = validFixture(
  "or-three-nand",
  "OR as NAND(NOT A, NOT B): three NANDs.",
  ORACLE.OR,
  (g) => {
    const a = g.input("A");
    const b = g.input("B");
    g.output("Y", g.nand(g.not(a), g.not(b)));
  },
);

export const XOR_FOUR_NAND = validFixture(
  "xor-four-nand",
  "XOR from four NANDs, the same topology as X Layer OnlyTestXLayer #1.",
  ORACLE.XOR,
  (g) => {
    const a = g.input("A");
    const b = g.input("B");
    const shared = g.nand(a, b);
    g.output("Y", g.nand(g.nand(a, shared), g.nand(b, shared)));
  },
);

export const XNOR_FIVE_NAND = validFixture(
  "xnor-five-nand",
  "XNOR as NOT(XOR): five NANDs.",
  ORACLE.XNOR,
  (g) => {
    const a = g.input("A");
    const b = g.input("B");
    const shared = g.nand(a, b);
    g.output("Y", g.not(g.nand(g.nand(a, shared), g.nand(b, shared))));
  },
);

export const HALF_ADDER = validFixture(
  "half-adder",
  "Sum = XOR(A, B) and carry = AND(A, B) sharing one NAND(A, B): five NANDs, two outputs.",
  ORACLE.HALF_ADDER,
  (g) => {
    const a = g.input("A");
    const b = g.input("B");
    const shared = g.nand(a, b);
    g.output("S", g.nand(g.nand(a, shared), g.nand(b, shared)));
    g.output("C", g.not(shared));
  },
);

export const MAJORITY_3 = validFixture(
  "majority-3",
  "Majority of three as NOT(NAND(A,B) AND NAND(B,C) AND NAND(A,C)): six NANDs.",
  ORACLE.MAJORITY,
  (g) => {
    const a = g.input("A");
    const b = g.input("B");
    const c = g.input("C");
    const ab = g.nand(a, b);
    const bc = g.nand(b, c);
    const ac = g.nand(a, c);
    g.output("M", g.nand(g.not(g.nand(ab, bc)), ac));
  },
);

export const FULL_ADDER = validFixture(
  "full-adder-nine-nand",
  "The classic nine-NAND full adder: sum and carry out of A + B + Cin.",
  ORACLE.FULL_ADDER,
  (g) => {
    const a = g.input("A");
    const b = g.input("B");
    const carryIn = g.input("Cin");
    const ab = g.nand(a, b);
    const halfSum = g.nand(g.nand(a, ab), g.nand(b, ab));
    const mixed = g.nand(halfSum, carryIn);
    g.output("S", g.nand(g.nand(halfSum, mixed), g.nand(carryIn, mixed)));
    g.output("Cout", g.nand(ab, mixed));
  },
);

/**
 * A learner's XOR that only lights for A=1, B=0. It first fails on row 2
 * (A=0, B=1), which also pins LSB-first row order: an MSB-first enumeration
 * would put that row at index 1.
 */
export const WRONG_XOR = {
  ...validFixture(
    "wrong-xor-missing-half",
    "Meant to be XOR, but computes A AND NOT B: fails the XOR mission first on row 2 (A=0, B=1).",
    defineFunction("A AND NOT B", 2, 1, (x) => [and(x(0), not(x(1)))]),
    (g) => {
      const a = g.input("A");
      const b = g.input("B");
      g.output("Y", g.not(g.nand(a, g.not(b))));
    },
  ),
  intended: ORACLE.XOR,
} satisfies OracleFixture;

export const NAND_AND_PAIR = validFixture(
  "nand-feeds-and",
  "Output N is NAND(A, B), and the same gate also feeds the NOT that drives output Y: an output driver that feeds another gate.",
  defineFunction("NAND, AND", 2, 2, (x) => [nand(x(0), x(1)), and(x(0), x(1))]),
  (g) => {
    const a = g.input("A");
    const b = g.input("B");
    const shared = g.nand(a, b);
    g.output("N", shared);
    g.output("Y", g.not(shared));
  },
);

export const PASS_THROUGH = validFixture(
  "input-passthrough",
  "Output A' is wired straight from input A, which the processor cannot expose without a buffer.",
  defineFunction("A, NAND", 2, 2, (x) => [x(0), nand(x(0), x(1))]),
  (g) => {
    const a = g.input("A");
    const b = g.input("B");
    g.output("A'", a);
    g.output("N", g.nand(a, b));
  },
);

export const SHARED_OUTPUT = validFixture(
  "shared-output",
  "One XOR signal drives two outputs, which cannot both be the last signal without buffers.",
  defineFunction("XOR, XOR", 2, 2, (x) => [xor(x(0), x(1)), xor(x(0), x(1))]),
  (g) => {
    const a = g.input("A");
    const b = g.input("B");
    const shared = g.nand(a, b);
    const sum = g.nand(g.nand(a, shared), g.nand(b, shared));
    g.output("Y0", sum);
    g.output("Y1", sum);
  },
);

export const HALF_ADDER_WITH_REF = validFixture(
  "half-adder-ref-xor",
  "Half adder whose sum is a REF to X Layer OnlyTestXLayer #1 (another author's XOR) and whose carry is NOT(NAND(A, B)).",
  ORACLE.HALF_ADDER,
  (g) => {
    const a = g.input("A");
    const b = g.input("B");
    g.output("S", g.module(XOR_1_BINDING, [a, b])(0));
    g.output("C", g.not(g.nand(a, b)));
  },
  [XOR_1_CHILD],
);

export const FIXTURES: readonly OracleFixture[] = [
  AND_NAND_ONLY,
  AND_ALTERNATIVE,
  OR_THREE_NAND,
  XOR_FOUR_NAND,
  XNOR_FIVE_NAND,
  HALF_ADDER,
  MAJORITY_3,
  FULL_ADDER,
  WRONG_XOR,
  NAND_AND_PAIR,
  PASS_THROUGH,
  SHARED_OUTPUT,
  HALF_ADDER_WITH_REF,
];

/** Resolves REF children from the fixture's own hand-decoded netlists. */
export function resolverFor(fixture: OracleFixture): CircuitResolver {
  return (ref) => {
    const child = fixture.children.find(
      (candidate) =>
        candidate.cpu.toLowerCase() === ref.cpu.toLowerCase() &&
        candidate.id === ref.id,
    );
    return child
      ? {
          nIn: child.nIn,
          nOut: child.nOut,
          nState: 0,
          elements: child.elements,
        }
      : undefined;
  };
}
