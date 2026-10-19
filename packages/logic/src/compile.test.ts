import {
  type CircuitResolver,
  decodeNetlist,
  netlistDigest,
  truthTable as netlistTruthTable,
  type ResolvedCircuit,
} from "@gatequest/tapeout";
import { describe, expect, it } from "vitest";
import { compile, verifyCompiled } from "./compile";
import {
  andCircuit,
  andModule,
  circuit,
  FIXTURE_CPU,
  hexToBytes,
  inputNode,
  moduleNode,
  nandNode,
  outputNode,
  wire,
  XOR_CPU,
  XOR_NETLIST,
  xorCircuit,
  xorModule,
} from "./test-circuits";
import type { Circuit, CompileResult, ModuleBinding } from "./types";
import { validate } from "./validate";

type Compiled = Extract<CompileResult, { ok: true }>;

const AND_BYTES = "0x0000000200000300000004000004";
const XOR_REF =
  "02839bdd6fa7a66416a609a735e11de5411b98574e0000000000000001" +
  "0201" +
  "000002000003";
const AND_REF =
  "0200000000000000000000000000000000000000aa0000000000000001" +
  "0201" +
  "000002000003";

const NO_CHILDREN: CircuitResolver = () => undefined;

function child(bytes: string, nIn: number, nOut: number): ResolvedCircuit {
  return {
    nIn,
    nOut,
    nState: 0,
    elements: decodeNetlist(hexToBytes(bytes), nIn),
  };
}

/** Serves the real X Layer XOR netlist for (XOR_CPU, 1) and the fixture AND for (FIXTURE_CPU, 1). */
const chainChildren: CircuitResolver = (ref) => {
  if (ref.id !== 1n) return undefined;
  if (ref.cpu.toLowerCase() === XOR_CPU.toLowerCase())
    return child(XOR_NETLIST, 2, 1);
  if (ref.cpu.toLowerCase() === FIXTURE_CPU.toLowerCase())
    return child(AND_BYTES, 2, 1);
  return undefined;
};

function compiled(draft: Circuit): Compiled {
  const result = compile(draft);
  if (!result.ok) {
    throw new Error(
      `expected the draft to compile: ${result.issues.map((i) => i.message).join(" ")}`,
    );
  }
  return result;
}

function failureCodes(draft: Circuit): string[] {
  const result = compile(draft);
  return result.ok ? [] : result.issues.map((issue) => issue.code);
}

function compiledColumn(
  result: Compiled,
  resolve: CircuitResolver = NO_CHILDREN,
): number[][] {
  return netlistTruthTable(result.netlist, resolve);
}

/** NAND-only half adder: XOR on signal 7 (sum), NAND(n1, n1) on signal 8 (carry). */
const HALF_ADDER_BYTES =
  "0x00000002000003000000020000040000000300000400000005000006" +
  "00000004000004";
const HALF_ADDER_REF =
  "0200000000000000000000000000000000000000aa0000000000000003" +
  "0202" +
  "000002000003";

const halfAdderChild: CircuitResolver = (ref) =>
  ref.id === 3n ? child(HALF_ADDER_BYTES, 2, 2) : undefined;

/** One two-output half-adder module; `pins` says which module output feeds Sum and Carry. */
function halfAdderParent(pins: [string, string]): Circuit {
  const module = andModule({
    circuitId: "3",
    nOut: 2,
    label: "Half adder",
    outputNames: ["S", "C"],
    truthTable: [
      [0, 0],
      [1, 0],
      [1, 0],
      [0, 1],
    ],
  });
  return circuit(
    [
      inputNode("in-a", 0, "Sensor A"),
      inputNode("in-b", 1, "Sensor B"),
      moduleNode("module-1", module),
      outputNode("out-sum", 0, "Sum"),
      outputNode("out-carry", 1, "Carry"),
    ],
    [
      wire("w1", "in-a:out", "module-1:i0"),
      wire("w2", "in-b:out", "module-1:i1"),
      wire("w3", `module-1:${pins[0]}`, "out-sum:in"),
      wire("w4", `module-1:${pins[1]}`, "out-carry:in"),
    ],
  );
}

/** Y = AND(A, B) OR C: the AND draft after the learner added input C. */
function andOrC(): Circuit {
  return circuit(
    [
      inputNode("in-a", 0, "Sensor A"),
      inputNode("in-b", 1, "Sensor B"),
      inputNode("in-c", 2, "Sensor C"),
      nandNode("nand-1"),
      nandNode("nand-2"),
      nandNode("nand-3"),
      outputNode("out", 0, "Gate open"),
    ],
    [
      wire("w1", "in-a:out", "nand-1:a"),
      wire("w2", "in-b:out", "nand-1:b"),
      wire("w3", "in-c:out", "nand-3:a"),
      wire("w4", "in-c:out", "nand-3:b"),
      wire("w5", "nand-1:out", "nand-2:a"),
      wire("w6", "nand-3:out", "nand-2:b"),
      wire("w7", "nand-2:out", "out:in"),
    ],
  );
}

/** XOR_CPU #1 as a 3-input module: a binding that cannot agree with xorModule(). */
function threeInputXor(): ModuleBinding {
  return xorModule({
    nIn: 3,
    inputNames: ["A", "B", "C"],
    truthTable: [[0], [1], [1], [0], [1], [0], [0], [1]],
  });
}

function parentOf(modules: ModuleBinding[], outputs: string[]): Circuit {
  return circuit(
    [
      inputNode("in-a", 0, "Sensor A"),
      inputNode("in-b", 1, "Sensor B"),
      ...modules.map((module, i) => moduleNode(`module-${i + 1}`, module)),
      ...outputs.map((label, i) => outputNode(`out-${i}`, i, label)),
    ],
    [
      ...modules.flatMap((_, i) => [
        wire(`w-a${i}`, "in-a:out", `module-${i + 1}:i0`),
        wire(`w-b${i}`, "in-b:out", `module-${i + 1}:i1`),
      ]),
      ...outputs.map((_, i) =>
        wire(`w-o${i}`, `module-${i + 1}:o0`, `out-${i}:in`),
      ),
    ],
  );
}

describe("compile", () => {
  describe("Mission 1 AND from two NANDs", () => {
    it("compiles to NAND(A, B) then NAND(n1, n1)", () => {
      // #when
      const result = compiled(andCircuit());

      // #then
      expect(result.bytes).toBe(AND_BYTES);
    });

    it("needs no output buffer", () => {
      // #when
      const result = compiled(andCircuit());

      // #then
      expect([
        result.bufferedOutputs,
        result.nandCount,
        result.refCount,
      ]).toEqual([0, 2, 0]);
    });

    it("evaluates to 0, 0, 0, 1 under TapeOut semantics", () => {
      // #when
      const rows = compiledColumn(compiled(andCircuit()));

      // #then
      expect(rows).toEqual([[0], [0], [0], [1]]);
    });

    it("maps every pin to its netlist signal", () => {
      // #when
      const { signalOf } = compiled(andCircuit());

      // #then
      expect(signalOf).toEqual({
        "in-a:out": 2,
        "in-b:out": 3,
        "nand-1:a": 2,
        "nand-1:b": 3,
        "nand-1:out": 4,
        "nand-2:a": 4,
        "nand-2:b": 4,
        "nand-2:out": 5,
        "out:in": 5,
      });
    });

    it("identifies the draft by the keccak256 of its bytes", () => {
      // #when
      const result = compiled(andCircuit());

      // #then
      expect(result.digest).toBe(netlistDigest(hexToBytes(result.bytes)));
    });
  });

  describe("Mission 2 XOR from four NANDs", () => {
    it("reproduces the bytes of circuit #1 on X Layer CPU #0", () => {
      // #when
      const result = compiled(xorCircuit());

      // #then
      expect(result.bytes).toBe(XOR_NETLIST);
    });

    it("evaluates to 0, 1, 1, 0 under TapeOut semantics", () => {
      // #when
      const rows = compiledColumn(compiled(xorCircuit()));

      // #then
      expect(rows).toEqual([[0], [1], [1], [0]]);
    });

    it("breaks scheduling ties by node order", () => {
      // #given
      const draft = xorCircuit();
      const [inA, inB, nand1, nand2, nand3, ...rest] = draft.nodes;
      const reordered = {
        ...draft,
        nodes: [inA, inB, nand1, nand3, nand2, ...rest].filter(
          (n) => n !== undefined,
        ),
      };

      // #when
      const result = compiled(reordered);

      // #then
      expect(result.bytes).toBe(
        "0x00000002000003000000030000040000000200000400000006000005",
      );
    });

    it("produces the same bytes whatever order the wires were drawn in", () => {
      // #given
      const draft = xorCircuit();
      const redrawn = { ...draft, wires: draft.wires.toReversed() };

      // #when
      const result = compiled(redrawn);

      // #then
      expect(result.bytes).toBe(compiled(draft).bytes);
    });
  });

  describe("output buffering", () => {
    it("buffers an output wired straight from an input and still verifies", () => {
      // #given
      const draft = circuit(
        [inputNode("in-a", 0, "Sensor A"), outputNode("out", 0, "Lamp")],
        [wire("w1", "in-a:out", "out:in")],
      );

      // #when
      const result = compiled(draft);

      // #then
      expect([
        result.bytes,
        result.bufferedOutputs,
        verifyCompiled(draft, result, NO_CHILDREN).equivalent,
      ]).toEqual(["0x0000000200000200000003000003", 1, true]);
    });

    it("buffers two outputs driven by the same gate and still verifies", () => {
      // #given
      const draft = circuit(
        [
          inputNode("in-a", 0, "Sensor A"),
          inputNode("in-b", 1, "Sensor B"),
          nandNode("nand-1"),
          outputNode("out-0", 0, "Lamp"),
          outputNode("out-1", 1, "Bell"),
        ],
        [
          wire("w1", "in-a:out", "nand-1:a"),
          wire("w2", "in-b:out", "nand-1:b"),
          wire("w3", "nand-1:out", "out-0:in"),
          wire("w4", "nand-1:out", "out-1:in"),
        ],
      );

      // #when
      const result = compiled(draft);

      // #then
      expect([
        result.bytes,
        result.bufferedOutputs,
        verifyCompiled(draft, result, NO_CHILDREN).equivalent,
      ]).toEqual([
        "0x00000002000003" +
          "00000004000004" +
          "00000004000004" +
          "00000005000005" +
          "00000006000006",
        2,
        true,
      ]);
    });

    it("buffers when an output gate also feeds another gate", () => {
      // #given
      const draft = circuit(
        [
          inputNode("in-a", 0, "Sensor A"),
          inputNode("in-b", 1, "Sensor B"),
          nandNode("nand-1"),
          nandNode("nand-2"),
          outputNode("out-0", 0, "Lamp"),
          outputNode("out-1", 1, "Bell"),
        ],
        [
          wire("w1", "in-a:out", "nand-1:a"),
          wire("w2", "in-b:out", "nand-1:b"),
          wire("w3", "nand-1:out", "nand-2:a"),
          wire("w4", "in-b:out", "nand-2:b"),
          wire("w5", "nand-1:out", "out-0:in"),
          wire("w6", "nand-2:out", "out-1:in"),
        ],
      );

      // #when
      const result = compiled(draft);

      // #then
      expect([
        result.bufferedOutputs,
        verifyCompiled(draft, result, NO_CHILDREN).equivalent,
      ]).toEqual([2, true]);
    });
  });

  describe("dead code", () => {
    it("leaves out a gate that feeds no output", () => {
      // #given
      const base = andCircuit();
      const draft = {
        ...base,
        nodes: [...base.nodes, nandNode("nand-3")],
        wires: [
          ...base.wires,
          wire("w6", "in-a:out", "nand-3:a"),
          wire("w7", "nand-1:out", "nand-3:b"),
        ],
      };

      // #when
      const result = compiled(draft);

      // #then
      expect(result.bytes).toBe(AND_BYTES);
    });

    it("warns about the gate it leaves out", () => {
      // #given
      const base = andCircuit();
      const draft = {
        ...base,
        nodes: [...base.nodes, nandNode("nand-3")],
        wires: [
          ...base.wires,
          wire("w6", "in-a:out", "nand-3:a"),
          wire("w7", "nand-1:out", "nand-3:b"),
        ],
      };

      // #when
      const warnings = validate(draft).filter(
        (issue) => issue.severity === "warning",
      );

      // #then
      expect(warnings.map(({ code, nodeIds }) => ({ code, nodeIds }))).toEqual([
        { code: "UNUSED_GATE", nodeIds: ["nand-3"] },
      ]);
    });
  });

  describe("modules", () => {
    it("compiles a parent holding only the XOR module to a single REF record", () => {
      // #when
      const result = compiled(parentOf([xorModule()], ["Diverter"]));

      // #then
      expect([
        result.bytes,
        result.refCount,
        result.nandCount,
        result.bufferedOutputs,
      ]).toEqual([`0x${XOR_REF}`, 1, 0, 0]);
    });

    it("verifies the single-REF parent against the real XOR netlist bytes", () => {
      // #given
      const draft = parentOf([xorModule()], ["Diverter"]);

      // #when
      const verification = verifyCompiled(
        draft,
        compiled(draft),
        chainChildren,
      );

      // #then
      expect(verification).toEqual({
        equivalent: true,
        mismatchedRows: [],
        unresolved: [],
      });
    });

    it("compiles a half adder of two modules with a direct tail", () => {
      // #when
      const result = compiled(
        parentOf([xorModule(), andModule()], ["Sum", "Carry"]),
      );

      // #then
      expect([result.bytes, result.bufferedOutputs]).toEqual([
        `0x${XOR_REF}${AND_REF}`,
        0,
      ]);
    });

    it("verifies the half adder: A=1, B=1 gives sum 0, carry 1", () => {
      // #given
      const draft = parentOf([xorModule(), andModule()], ["Sum", "Carry"]);
      const result = compiled(draft);

      // #when
      const verification = verifyCompiled(draft, result, chainChildren);

      // #then
      expect([
        verification.equivalent,
        compiledColumn(result, chainChildren)[3],
      ]).toEqual([true, [0, 1]]);
    });

    it("compiles a module that has not been read, since a REF needs no truth table", () => {
      // #when
      const result = compile(
        parentOf([xorModule({ truthTable: undefined })], ["Diverter"]),
      );

      // #then
      expect(result.ok).toBe(true);
    });

    it("orders the tail by output index, not by node order", () => {
      // #given
      const draft = circuit(
        [
          inputNode("in-a", 0, "Sensor A"),
          inputNode("in-b", 1, "Sensor B"),
          moduleNode("module-1", andModule()),
          moduleNode("module-2", xorModule()),
          outputNode("out-carry", 1, "Carry"),
          outputNode("out-sum", 0, "Sum"),
        ],
        [
          wire("w1", "in-a:out", "module-1:i0"),
          wire("w2", "in-b:out", "module-1:i1"),
          wire("w3", "in-a:out", "module-2:i0"),
          wire("w4", "in-b:out", "module-2:i1"),
          wire("w5", "module-1:o0", "out-carry:in"),
          wire("w6", "module-2:o0", "out-sum:in"),
        ],
      );

      // #when
      const result = compiled(draft);

      // #then
      expect(result.bytes).toBe(`0x${XOR_REF}${AND_REF}`);
    });

    it("keeps a two-output module last when its pins map onto the outputs in order", () => {
      // #given
      const draft = halfAdderParent(["o0", "o1"]);

      // #when
      const result = compiled(draft);

      // #then
      expect([
        result.bytes,
        result.bufferedOutputs,
        verifyCompiled(draft, result, halfAdderChild).equivalent,
      ]).toEqual([`0x${HALF_ADDER_REF}`, 0, true]);
    });

    it("buffers a two-output module whose pins reach the outputs crossed", () => {
      // #given
      const draft = halfAdderParent(["o1", "o0"]);

      // #when
      const result = compiled(draft);

      // #then
      expect([
        result.bufferedOutputs,
        verifyCompiled(draft, result, halfAdderChild).equivalent,
      ]).toEqual([2, true]);
    });

    it("refuses two modules that name one chain circuit with different pin counts", () => {
      // #given module-1 and module-2 both point at XOR_CPU #1, but module-2 claims 3 inputs
      const draft = circuit(
        [
          inputNode("in-a", 0, "Sensor A"),
          inputNode("in-b", 1, "Sensor B"),
          moduleNode("module-1", xorModule()),
          moduleNode("module-2", threeInputXor()),
          outputNode("out-0", 0, "Y0"),
          outputNode("out-1", 1, "Y1"),
        ],
        [
          wire("w1", "in-a:out", "module-1:i0"),
          wire("w2", "in-b:out", "module-1:i1"),
          wire("w3", "in-a:out", "module-2:i0"),
          wire("w4", "in-b:out", "module-2:i1"),
          wire("w5", "in-b:out", "module-2:i2"),
          wire("w6", "module-1:o0", "out-0:in"),
          wire("w7", "module-2:o0", "out-1:in"),
        ],
      );

      // #when
      const result = compile(draft);

      // #then TapeOut reverts "REF: pin mismatch" for at least one of the two REFs
      expect(
        result.ok
          ? []
          : result.issues.map(({ code, nodeIds }) => ({ code, nodeIds })),
      ).toEqual([
        { code: "MODULE_PIN_MISMATCH", nodeIds: ["module-1", "module-2"] },
      ]);
    });

    it("refuses two modules that name one chain circuit with different truth tables", () => {
      // #given XOR_CPU #1 cached once as XOR and once as AND
      const draft = parentOf(
        [
          xorModule(),
          xorModule({ label: "AND?", truthTable: [[0], [0], [0], [1]] }),
        ],
        ["Y0", "Y1"],
      );

      // #when
      const result = compile(draft);

      // #then
      expect(
        result.ok
          ? []
          : result.issues.map(({ code, nodeIds }) => ({ code, nodeIds })),
      ).toEqual([
        { code: "MODULE_PIN_MISMATCH", nodeIds: ["module-1", "module-2"] },
      ]);
    });

    it.each([
      ["under different labels", xorModule({ label: "Parity" })],
      [
        "when one of them has not been read",
        xorModule({ truthTable: undefined }),
      ],
      [
        "with the processor address in another case",
        xorModule({ cpu: "0x839bdd6fa7a66416a609a735e11de5411b98574e" }),
      ],
    ])("compiles two modules that name one chain circuit and agree, %s", (_case, second) => {
      // #given
      const draft = parentOf([xorModule(), second], ["Y0", "Y1"]);

      // #when
      const result = compile(draft);

      // #then
      expect(result.ok).toBe(true);
    });
  });

  describe("errors", () => {
    it.each([
      [
        "an output with no wire",
        {
          ...andCircuit(),
          wires: andCircuit().wires.filter((w) => w.id !== "w5"),
        },
        ["UNDRIVEN_OUTPUT"],
      ],
      [
        "an unconnected pin in the output cone",
        {
          ...andCircuit(),
          wires: andCircuit().wires.filter((w) => w.id !== "w4"),
        },
        ["UNCONNECTED_INPUT"],
      ],
      [
        "a module whose binding is inconsistent",
        parentOf([xorModule({ inputNames: ["A"] })], ["Diverter"]),
        ["MODULE_PIN_MISMATCH"],
      ],
      [
        "a module bound to a chain other than X Layer",
        parentOf([xorModule({ chainId: 56 })], ["Diverter"]),
        ["MODULE_PIN_MISMATCH"],
      ],
      [
        "a loop",
        circuit(
          [
            inputNode("in-a", 0, "Sensor A"),
            nandNode("nand-1"),
            nandNode("nand-2"),
            outputNode("out", 0, "Lamp"),
          ],
          [
            wire("w1", "in-a:out", "nand-1:a"),
            wire("w2", "nand-2:out", "nand-1:b"),
            wire("w3", "nand-1:out", "nand-2:a"),
            wire("w4", "in-a:out", "nand-2:b"),
            wire("w5", "nand-2:out", "out:in"),
          ],
        ),
        ["CYCLE"],
      ],
      [
        "no outputs at all",
        circuit([inputNode("in-a", 0, "Sensor A")], []),
        ["UNDRIVEN_OUTPUT"],
      ],
    ])("refuses %s", (_case, draft, codes) => {
      // #when
      const result = failureCodes(draft);

      // #then
      expect(result).toEqual(codes);
    });

    it("reports only errors, not warnings, when it refuses", () => {
      // #given
      const base = andCircuit();
      const draft = {
        ...base,
        nodes: [...base.nodes, nandNode("nand-3")],
        wires: base.wires.filter((w) => w.id !== "w5"),
      };

      // #when
      const result = compile(draft);

      // #then
      expect(
        result.ok ? [] : result.issues.map((issue) => issue.severity),
      ).toEqual(["error"]);
    });
  });
});

describe("verifyCompiled", () => {
  it("confirms the AND draft matches its compiled bytes", () => {
    // #given
    const draft = andCircuit();

    // #when
    const verification = verifyCompiled(draft, compiled(draft), NO_CHILDREN);

    // #then
    expect(verification).toEqual({
      equivalent: true,
      mismatchedRows: [],
      unresolved: [],
    });
  });

  it("lists the rows where a child does not behave like the module's cached table", () => {
    // #given
    const draft = parentOf([xorModule()], ["Diverter"]);
    const andUnderXorRef: CircuitResolver = (ref) =>
      ref.id === 1n ? child(AND_BYTES, 2, 1) : undefined;

    // #when
    const verification = verifyCompiled(draft, compiled(draft), andUnderXorRef);

    // #then
    expect([verification.equivalent, verification.mismatchedRows]).toEqual([
      false,
      [1, 2, 3],
    ]);
  });

  it("lists a child the resolver cannot supply and fails every row", () => {
    // #given
    const draft = parentOf([xorModule()], ["Diverter"]);

    // #when
    const verification = verifyCompiled(draft, compiled(draft), NO_CHILDREN);

    // #then
    expect(verification).toEqual({
      equivalent: false,
      mismatchedRows: [0, 1, 2, 3],
      unresolved: [{ cpu: XOR_CPU, id: 1n }],
    });
  });

  it("follows REFs inside children to find a missing grandchild", () => {
    // #given
    const wrapper = andModule({
      circuitId: "2",
      label: "XOR wrapper",
      truthTable: [[0], [1], [1], [0]],
    });
    const draft = parentOf([wrapper], ["Diverter"]);
    const onlyWrapper: CircuitResolver = (ref) =>
      ref.id === 2n
        ? {
            nIn: 2,
            nOut: 1,
            nState: 0,
            elements: [
              {
                op: "REF",
                cpu: XOR_CPU,
                id: 1n,
                nIns: 2,
                nOuts: 1,
                ins: [2, 3],
              },
            ],
          }
        : undefined;

    // #when
    const verification = verifyCompiled(draft, compiled(draft), onlyWrapper);

    // #then
    expect(verification.unresolved).toEqual([{ cpu: XOR_CPU, id: 1n }]);
  });

  it("fails every row of a module that has not been read", () => {
    // #given
    const draft = parentOf(
      [xorModule({ truthTable: undefined })],
      ["Diverter"],
    );

    // #when
    const verification = verifyCompiled(draft, compiled(draft), chainChildren);

    // #then
    expect([verification.equivalent, verification.mismatchedRows]).toEqual([
      false,
      [0, 1, 2, 3],
    ]);
  });

  it("refuses to call a child with state equivalent to a truth table", () => {
    // #given
    const draft = parentOf([xorModule()], ["Diverter"]);
    const latchedChild: CircuitResolver = () => ({
      nIn: 2,
      nOut: 1,
      nState: 1,
      elements: [
        { op: "LATCH", d: 5 },
        { op: "NAND", a: 2, b: 4 },
      ],
    });

    // #when
    const verification = verifyCompiled(draft, compiled(draft), latchedChild);

    // #then
    expect([verification.equivalent, verification.mismatchedRows]).toEqual([
      false,
      [0, 1, 2, 3],
    ]);
  });

  it("fails every row when the draft gained an input the compiled netlist lacks", () => {
    // #given the AND compiled earlier, and the draft since grown to AND(A, B) OR C, which differs when C = 1
    const stale = compiled(andCircuit());

    // #when
    const verification = verifyCompiled(andOrC(), stale, NO_CHILDREN);

    // #then rows are indexed by the netlist's packed input
    expect(verification).toEqual({
      equivalent: false,
      mismatchedRows: [0, 1, 2, 3],
      unresolved: [],
    });
  });

  it("fails every row when the compiled netlist has an input the draft lost", () => {
    // #given the AND compiled with a spare input C, and the draft without it
    const base = andCircuit();
    const wider = compiled({
      ...base,
      nodes: [...base.nodes, inputNode("in-c", 2, "Sensor C")],
    });

    // #when
    const verification = verifyCompiled(base, wider, NO_CHILDREN);

    // #then
    expect(verification).toEqual({
      equivalent: false,
      mismatchedRows: [0, 1, 2, 3, 4, 5, 6, 7],
      unresolved: [],
    });
  });

  it("fails every row of a draft that validate() would not let compile", () => {
    // #given the AND compiled, and the same draft with a wire left from a deleted part
    const draft = andCircuit();
    const broken = {
      ...draft,
      wires: [...draft.wires, wire("w6", "ghost:out", "nand-2:a")],
    };

    // #when
    const verification = verifyCompiled(broken, compiled(draft), NO_CHILDREN);

    // #then
    expect(verification).toEqual({
      equivalent: false,
      mismatchedRows: [0, 1, 2, 3],
      unresolved: [],
    });
  });

  it("fails every row when a child's pin counts differ from the module binding", () => {
    // #given
    const draft = parentOf([xorModule()], ["Diverter"]);
    const widerChild: CircuitResolver = () => child(XOR_NETLIST, 3, 1);

    // #when
    const verification = verifyCompiled(draft, compiled(draft), widerChild);

    // #then
    expect(verification).toEqual({
      equivalent: false,
      mismatchedRows: [0, 1, 2, 3],
      unresolved: [],
    });
  });
});
