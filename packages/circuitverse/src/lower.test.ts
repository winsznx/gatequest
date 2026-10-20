import { compile, truthTable } from "@gatequest/logic";
import { describe, expect, it } from "vitest";
import type { GateType } from "./elements";
import { importScope, listScopes } from "./import";
import type { JsonObject } from "./json";
import { lowerToNand } from "./lower";
import type { ImportResult } from "./report";
import { projectOf, testProject, testScope } from "./test-projects";

function importOnly(scope: JsonObject, outputs?: number[]): ImportResult {
  return importScope(
    projectOf(testProject([scope])),
    "1",
    outputs ? { outputs } : {},
  );
}

function errors(result: ImportResult): string[] {
  return result.report.issues
    .filter((issue) => issue.severity === "error")
    .map((issue) => `${issue.code}: ${issue.message}`);
}

/** Plain Boolean definitions of CircuitVerse's gates, independent of the importer's own evaluator. */
const ORACLE: Record<
  Exclude<GateType, "NotGate">,
  (bits: number[]) => number
> = {
  AndGate: (bits) => (bits.includes(0) ? 0 : 1),
  NandGate: (bits) => (bits.includes(0) ? 1 : 0),
  OrGate: (bits) => (bits.includes(1) ? 1 : 0),
  NorGate: (bits) => (bits.includes(1) ? 0 : 1),
  XorGate: (bits) => bits.filter((bit) => bit === 1).length % 2,
  XnorGate: (bits) => 1 - (bits.filter((bit) => bit === 1).length % 2),
};

describe("lowerToNand", () => {
  it("lowers a 2-input XOR to the four-NAND XOR, the last one a copy for the output", () => {
    // #given XOR(A, B) driving output Y
    // #when it is lowered
    const records = lowerToNand(
      ["Input[0]", "Input[1]"],
      [{ sid: "Output[0]", source: "XorGate[0]" }],
      [{ sid: "XorGate[0]", op: "XOR", sources: ["Input[0]", "Input[1]"] }],
    );
    // #then the records are the XOR of TapeOut circuit #1
    expect(records).toEqual([
      { a: 2, b: 3, owner: "XorGate[0]", step: "x0" },
      { a: 2, b: 4, owner: "XorGate[0]", step: "x1" },
      { a: 3, b: 4, owner: "XorGate[0]", step: "x2" },
      { a: 5, b: 6, owner: "XorGate[0]", step: "out" },
    ]);
  });

  it("lowers a 3-input NAND as NAND(AND(x0, x1), x2)", () => {
    // #given NAND(A, B, C)
    // #when it is lowered
    const records = lowerToNand(
      ["A", "B", "C"],
      [{ sid: "Y", source: "G" }],
      [{ sid: "G", op: "NAND", sources: ["A", "B", "C"] }],
    );
    // #then AND(A, B) feeds the last NAND
    expect(records).toEqual([
      { a: 2, b: 3, owner: "G", step: "nand" },
      { a: 5, b: 5, owner: "G", step: "not" },
      { a: 4, b: 6, owner: "G", step: "out" },
    ]);
  });

  it("buffers an output wired straight to an input with two NANDs", () => {
    // #given output Y wired to input A
    // #when it is lowered
    const records = lowerToNand(["A"], [{ sid: "Y", source: "A" }], []);
    // #then Y reads NOT(NOT(A)), both NANDs credited to the output
    expect(records).toEqual([
      { a: 2, b: 2, owner: "Y", step: "buf0" },
      { a: 3, b: 3, owner: "Y", step: "out" },
    ]);
  });

  it("gives two outputs driven by one gate a last NAND each", () => {
    // #given AND(A, B) driving outputs Y1 and Y2
    // #when it is lowered
    const records = lowerToNand(
      ["A", "B"],
      [
        { sid: "Y1", source: "G" },
        { sid: "Y2", source: "G" },
      ],
      [{ sid: "G", op: "AND", sources: ["A", "B"] }],
    );
    // #then each output has its own copy of NOT(NAND(A, B))
    expect(records).toEqual([
      { a: 2, b: 3, owner: "G", step: "nand" },
      { a: 4, b: 4, owner: "G", step: "out" },
      { a: 4, b: 4, owner: "G", step: "out" },
    ]);
  });

  it("shares one NAND between gates that compute the same thing", () => {
    // #given AND(A, B) and XOR(A, B), the half adder
    // #when it is lowered
    const records = lowerToNand(
      ["A", "B"],
      [
        { sid: "sum", source: "X" },
        { sid: "carry", source: "N" },
      ],
      [
        { sid: "N", op: "AND", sources: ["B", "A"] },
        { sid: "X", op: "XOR", sources: ["A", "B"] },
      ],
    );
    // #then NAND(A, B) is built once and the circuit has five NANDs
    expect(records.map((record) => `${record.owner}/${record.step}`)).toEqual([
      "N/nand",
      "X/x1",
      "X/x2",
      "X/out",
      "N/out",
    ]);
  });
});

describe("gate lowering against CircuitVerse semantics", () => {
  const types: (keyof typeof ORACLE)[] = [
    "AndGate",
    "NandGate",
    "OrGate",
    "NorGate",
    "XorGate",
    "XnorGate",
  ];
  const cases = types.flatMap((type) =>
    [2, 3, 4, 7, 10].map((size) => ({ type, size })),
  );

  it.each(cases)("lowers a $size-input $type exactly", ({ type, size }) => {
    // #given a gate with `size` inputs over up to four distinct Inputs, reused in turn
    const scope = testScope();
    const distinct = Math.min(size, 4);
    const inputs = Array.from({ length: distinct }, (_, k) =>
      scope.input(`in${k}`),
    );
    const sources = Array.from(
      { length: size },
      (_, k) => inputs[k % distinct] ?? null,
    );
    scope.output("Y", scope.gate(type, sources));
    // #when it is imported
    const result = importOnly(scope.build());
    // #then every row equals the Boolean definition of the gate
    const expected = Array.from({ length: 2 ** distinct }, (_, row) => [
      ORACLE[type](sources.map((_, k) => (row >> (k % distinct)) & 1)),
    ]);
    expect(
      result.ok
        ? truthTable(result.circuit).map((row) => row.outputs)
        : errors(result),
    ).toEqual(expected);
  });
});

describe("imported circuits and the compiler", () => {
  it("compiles two outputs of one gate without NOT-NOT buffers", () => {
    // #given one AND gate driving two outputs
    const scope = testScope();
    const and = scope.gate("AndGate", [scope.input("A"), scope.input("B")]);
    scope.output("Y1", and);
    scope.output("Y2", and);
    const result = importOnly(scope.build());
    // #when the imported circuit is compiled
    const compiled = result.ok ? compile(result.circuit) : undefined;
    // #then the output copies already sit last, so nothing is appended
    expect(
      compiled?.ok
        ? [compiled.bytes, compiled.bufferedOutputs]
        : errors(result),
    ).toEqual(["0x000000020000030000000400000400000004000004", 0]);
  });

  it("imports an output wired straight to an input as NOT(NOT(input))", () => {
    // #given output Y wired to input A
    const scope = testScope();
    scope.output("Y", scope.input("A"));
    // #when it is imported
    const result = importOnly(scope.build());
    // #then two NANDs, credited to the output, pass A through
    expect(
      result.ok
        ? {
            table: truthTable(result.circuit).map((row) => row.outputs),
            steps: Object.values(result.report.provenance).map(
              (from) => `${from.cvType}:${from.step}`,
            ),
          }
        : errors(result),
    ).toEqual({
      table: [[0], [1]],
      steps: ["Input:null", "Output:buf0", "Output:out", "Output:null"],
    });
  });
});

describe("selection limits", () => {
  it("rejects a gate-level SR latch as a combinational loop", () => {
    // #given two NOR gates feeding each other
    const scope = testScope();
    const s = scope.input("S");
    const r = scope.input("R");
    const first = scope.gate("NorGate", [s, null], { label: "NOR1" });
    const second = scope.gate("NorGate", [r, first], { label: "NOR2" });
    scope.connect(second, scope.inputPins(first)[1] ?? -1);
    scope.output("Q", first);
    // #when Q is imported
    const result = importOnly(scope.build());
    // #then the loop is named
    expect(errors(result)).toEqual([
      'COMBINATIONAL_LOOP: "NOR1" (NorGate[0]) and "NOR2" (NorGate[1]) feed each other in a loop, which makes a latch or an oscillator rather than combinational logic. Break the loop in CircuitVerse or choose another output.',
    ]);
  });

  it("says a gate fed by its own output feeds its own input", () => {
    // #given an AND gate whose second input is its own output
    const scope = testScope();
    const a = scope.input("A");
    const self = scope.gate("AndGate", [a, null], { label: "self" });
    scope.connect(self, scope.inputPins(self)[1] ?? -1);
    scope.output("Q", self);
    // #when Q is imported
    const result = importOnly(scope.build());
    // #then the loop is described for one gate
    expect(errors(result)).toEqual([
      'COMBINATIONAL_LOOP: "self" (AndGate[0]) feeds its own input, which makes a latch or an oscillator rather than combinational logic. Break the loop in CircuitVerse or choose another output.',
    ]);
  });

  it("rejects an output that depends on no input", () => {
    // #given a NOT gate wired into itself, a ring oscillator
    const scope = testScope();
    const not = scope.gate("NotGate", [null], { label: "NOT" });
    scope.connect(not, scope.inputPins(not)[0] ?? -1);
    scope.output("Y", not);
    // #when it is imported
    const result = importOnly(scope.build());
    // #then there is nothing to switch
    expect(errors(result)).toEqual([
      'NO_INPUTS: "Y" (Output[0]) depends on no Input, so there is nothing to switch. GateQuest imports circuits with 1 to 4 inputs.',
    ]);
  });

  it("rejects a selection that depends on five inputs", () => {
    // #given a five-input AND
    const scope = testScope();
    const inputs = ["A", "B", "C", "D", "E"].map((label) => scope.input(label));
    scope.output("Y", scope.gate("AndGate", inputs, { label: "AND5" }));
    // #when it is imported
    const result = importOnly(scope.build());
    // #then the input limit is explained
    expect(errors(result)).toEqual([
      'TOO_MANY_INPUTS: "Y" (Output[0]) depends on 5 inputs ("A" (Input[0]), "B" (Input[1]), "C" (Input[2]), "D" (Input[3]) and 1 more). GateQuest imports circuits with 1 to 4 inputs.',
    ]);
  });

  it("rejects a selection that lowers to more parts than the workshop holds", () => {
    // #given a chain of 70 XOR gates, about 280 NANDs
    const scope = testScope();
    const a = scope.input("A");
    const b = scope.input("B");
    let chain = scope.gate("XorGate", [a, b]);
    for (let k = 1; k < 70; k++) {
      chain = scope.gate("XorGate", [chain, k % 2 === 0 ? a : b]);
    }
    scope.output("Y", chain);
    // #when it is imported
    const result = importOnly(scope.build());
    // #then it is refused for size
    expect(errors(result).map((issue) => issue.split(":")[0])).toEqual([
      "CIRCUIT_TOO_LARGE",
    ]);
  });

  it("marks a scope unsupported when no output fits the input limit", () => {
    // #given a scope whose only output depends on five inputs
    const scope = testScope();
    const inputs = ["A", "B", "C", "D", "E"].map((label) => scope.input(label));
    scope.output("Y", scope.gate("OrGate", inputs, { label: "OR5" }));
    // #when its scopes are listed
    const [summary] = listScopes(projectOf(testProject([scope.build()])));
    // #then it is unsupported because of the input limit
    expect({
      supported: summary?.supported,
      reasons: summary?.reasons.map((reason) => reason.code),
    }).toEqual({ supported: false, reasons: ["TOO_MANY_INPUTS"] });
  });
});
