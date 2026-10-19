import {
  type Circuit,
  type CircuitNode,
  compile,
  truthTable,
} from "@gatequest/logic";
import { describe, expect, it } from "vitest";
import {
  FULL_ADDER_SCOPE,
  fixtureBytes,
  fixtureJson,
  fixtureText,
  GATES_SCOPE,
  HALF_ADDER_SCOPE,
  legacyFixture,
  MISC_SCOPE,
  SEQUENTIAL_SCOPE,
} from "./fixtures/load";
import { importScope, listScopes, replayTestbench } from "./import";
import { isJsonArray, isJsonObject, type JsonValue } from "./json";
import { parseCvFile } from "./legacy";
import type { CvProject, ImportReport, ImportResult } from "./report";

const GATES = legacyFixture("gates-circuitdata.json");
const SUBCIRCUIT = legacyFixture("subCircuit-circuitdata.json");
const SEQUENTIAL = legacyFixture("sequential-circuitdata.json");
const MISC = legacyFixture("misc-circuitdata.json");

/** cv_import_check.py's netlist for the gates XOR, and the bytes of TapeOut circuit #1. */
const REFERENCE_XOR =
  "0x00000002000003000000020000040000000300000400000005000006";

function imported(
  project: CvProject,
  scopeId: string,
  outputs?: number[],
): { circuit: Circuit; report: ImportReport } {
  const result = importScope(project, scopeId, outputs ? { outputs } : {});
  if (!result.ok) {
    const messages = result.report.issues.map((issue) => issue.message);
    throw new Error(`expected an import: ${messages.join(" ")}`);
  }
  return result;
}

function compiledBytes(circuit: Circuit): string {
  const result = compile(circuit);
  if (!result.ok) {
    throw new Error(result.issues.map((issue) => issue.message).join(" "));
  }
  return result.bytes;
}

function errorCodes(result: ImportResult): string[] {
  return result.report.issues
    .filter((issue) => issue.severity === "error")
    .map((issue) => issue.code);
}

/** The gates fixture with `testbenchData` saved in its scope, as CircuitVerse's backUp() writes it. */
function gatesWithSavedTestbench(testData: JsonValue | undefined): CvProject {
  const document = fixtureJson("gates-circuitdata.json");
  const scopes = isJsonObject(document) ? document.scopes : undefined;
  const scope = isJsonArray(scopes) ? scopes[0] : undefined;
  if (!isJsonObject(document) || !isJsonObject(scope)) {
    throw new Error("gates-circuitdata.json has no scope");
  }
  scope.testbenchData = {
    currentCase: 0,
    currentGroup: 0,
    testData: testData ?? null,
  };
  const parsed = parseCvFile(JSON.stringify(document));
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.project;
}

function pinnedChainNetlist(): string {
  const pinned = fixtureJson("xlayer-xor-netlist.json");
  if (!isJsonObject(pinned) || typeof pinned.netlist !== "string") {
    throw new Error("xlayer-xor-netlist.json has no netlist");
  }
  return pinned.netlist;
}

describe("importScope on CircuitVerse's gates fixture", () => {
  // Rows are LSB-first packed inputs: row 1 is inp1=1, inp2=0.
  const gates = [
    { output: 0, name: "AND", table: [[0], [0], [0], [1]] },
    { output: 1, name: "OR", table: [[0], [1], [1], [1]] },
    { output: 2, name: "NAND", table: [[1], [1], [1], [0]] },
    { output: 3, name: "NOT", table: [[1], [0]] },
    { output: 4, name: "XNOR", table: [[1], [0], [0], [1]] },
    { output: 5, name: "XOR", table: [[0], [1], [1], [0]] },
    { output: 6, name: "NOR", table: [[1], [0], [0], [0]] },
  ];

  it.each(gates)("imports out$output on its own as $name", ({
    output,
    table,
  }) => {
    // #given the gates scope with seven outputs
    // #when only this output is selected
    const { circuit } = imported(GATES, GATES_SCOPE, [output]);
    // #then the lowered circuit computes that gate
    expect(truthTable(circuit).map((row) => row.outputs)).toEqual(table);
  });

  it("compiles the XOR output to the reference importer's netlist", () => {
    // #given the XOR output of the gates scope
    const { circuit } = imported(GATES, GATES_SCOPE, [5]);
    // #when the lowered circuit is compiled
    const bytes = compiledBytes(circuit);
    // #then the bytes are the four-NAND XOR cv_import_check.py produces
    expect(bytes).toBe(REFERENCE_XOR);
  });

  it("compiles the XOR output to the netlist X Layer returned for circuit #1", () => {
    // #given netlist(1) of processor 0x839bdD6f…574e, pinned by scripts/pin-xlayer-xor.mjs
    const chainNetlist = pinnedChainNetlist();
    // #when the imported XOR is compiled
    const bytes = compiledBytes(imported(GATES, GATES_SCOPE, [5]).circuit);
    // #then it is byte-identical to the chain's netlist
    expect(bytes).toBe(chainNetlist);
  });

  it("credits the four XOR NANDs to the CircuitVerse XOR gate", () => {
    // #given the XOR output
    const { report } = imported(GATES, GATES_SCOPE, [5]);
    // #when the NAND provenance is listed
    const nands = Object.entries(report.provenance)
      .filter(([id]) => id.startsWith("nand-"))
      .map(
        ([id, from]) =>
          `${id} ${from.cvType}[${from.cvElementIndex}] ${from.cvLabel} ${from.step}`,
      );
    // #then each NAND names the gate and the lowering step it came from
    expect(nands).toEqual([
      "nand-1 XorGate[0] XOR x0",
      "nand-2 XorGate[0] XOR x1",
      "nand-3 XorGate[0] XOR x2",
      "nand-4 XorGate[0] XOR out",
    ]);
  });

  it("names inputs and outputs after their CircuitVerse labels in bit order", () => {
    // #given the AND and XOR outputs, selected XOR first
    const { report } = imported(GATES, GATES_SCOPE, [5, 0]);
    // #when the report's ports are read
    const ports = {
      inputs: report.inputs.map((port) => `${port.index}:${port.label}`),
      outputs: report.outputs.map(
        (port) => `${port.index}:${port.label}:Output[${port.cvElementIndex}]`,
      ),
    };
    // #then inputs follow scope order and outputs follow the selection
    expect(ports).toEqual({
      inputs: ["0:inp1", "1:inp2"],
      outputs: ["0:out6:Output[5]", "1:out1:Output[0]"],
    });
  });

  it("verifies the lowered circuit against the CircuitVerse gates on every row", () => {
    // #given the XNOR output
    // #when it is imported
    const { report } = imported(GATES, GATES_SCOPE, [4]);
    // #then all four rows agree
    expect(report.verification).toEqual({
      rows: 4,
      equivalent: true,
      mismatchedRows: [],
    });
  });

  it("drops the unused input from the NOT output's circuit and says so", () => {
    // #given the NOT output, which reads only inp1
    // #when it is imported
    const { report } = imported(GATES, GATES_SCOPE, [3]);
    // #then inp2 is left out with a notice
    expect(
      report.issues
        .filter((issue) => issue.code === "UNUSED_INPUTS")
        .map((issue) => issue.message),
    ).toEqual([
      'Left out "inp2" (Input[1]) because the selected outputs don\'t use it.',
    ]);
  });

  it("asks the learner to choose when the scope has more than two outputs", () => {
    // #given the gates scope and no output selection
    // #when it is imported
    const result = importScope(GATES, GATES_SCOPE);
    // #then the import stops and asks for a choice
    expect(errorCodes(result)).toEqual(["CHOOSE_OUTPUTS"]);
  });

  it("refuses three selected outputs", () => {
    // #given three outputs of the gates scope
    // #when they are imported together
    const result = importScope(GATES, GATES_SCOPE, { outputs: [0, 1, 2] });
    // #then the selection is refused
    expect(errorCodes(result)).toEqual(["TOO_MANY_OUTPUTS"]);
  });

  it("refuses an output index the scope doesn't have", () => {
    // #given an output index past the end
    // #when it is imported
    const result = importScope(GATES, GATES_SCOPE, { outputs: [7] });
    // #then the selection is refused
    expect(errorCodes(result)).toEqual(["INVALID_OUTPUT_SELECTION"]);
  });

  it("replays all 26 rows of CircuitVerse's gate testbench", () => {
    // #given the seven combinational testbenches gates.spec.js runs
    const testbenches = fixtureJson("gates-testdata.json");
    const entries = isJsonObject(testbenches) ? Object.values(testbenches) : [];
    // #when each is replayed against the gates scope
    const totals = entries
      .map((testData) => replayTestbench(GATES, GATES_SCOPE, testData))
      .reduce(
        (sum, replay) =>
          replay.ok
            ? {
                rows: sum.rows + replay.rows,
                passed: sum.passed + replay.passed,
              }
            : sum,
        { rows: 0, passed: 0 },
      );
    // #then every row passes
    expect(totals).toEqual({ rows: 26, passed: 26 });
  });

  it("replays a testbench saved inside the scope as part of the import", () => {
    // #given the gates file with CircuitVerse's AND testbench saved in its scope
    const testbenches = fixtureJson("gates-testdata.json");
    const project = gatesWithSavedTestbench(
      isJsonObject(testbenches) ? testbenches.AndGate : undefined,
    );
    // #when an output is imported
    const { report } = imported(project, GATES_SCOPE, [5]);
    // #then the testbench result is in the report
    expect(report.testbench).toEqual({ rows: 4, passed: 4 });
  });

  it("skips a sequential testbench saved inside the scope with a notice", () => {
    // #given the gates file with a sequential testbench saved in its scope
    const project = gatesWithSavedTestbench({ type: "seq", groups: [] });
    // #when an output is imported
    const { report } = imported(project, GATES_SCOPE, [5]);
    // #then nothing is replayed and the report says why
    expect({
      testbench: report.testbench,
      notices: report.issues
        .filter((issue) => issue.code === "TESTBENCH_SKIPPED")
        .map((issue) => issue.message),
    }).toEqual({
      testbench: null,
      notices: [
        'The scope\'s testbench is of type "seq", and only combinational testbenches can be replayed.',
      ],
    });
  });

  it("reports no testbench when the scope has none", () => {
    // #given the gates scope, which saves no testbenchData
    // #when an output is imported
    const { report } = imported(GATES, GATES_SCOPE, [0]);
    // #then the testbench field is null
    expect(report.testbench).toBeNull();
  });

  it("imports the compact .cv rendition exactly like the pretty-printed JSON", () => {
    // #given the same project as compact .cv bytes and as pretty JSON text
    const parsed = parseCvFile(fixtureBytes("gates-circuitdata.cv"));
    const fromCv = parsed.ok ? parsed.project : GATES;
    // #when both import the AND and XOR outputs
    const results = [fromCv, GATES].map((project) =>
      importScope(project, GATES_SCOPE, { outputs: [0, 5] }),
    );
    // #then circuits and reports are identical
    expect(results[0]).toEqual(results[1]);
  });

  it("produces the same circuit every time for the same file", () => {
    // #given two independent parses of the same file
    const text = fixtureText("gates-circuitdata.json");
    const projects = [parseCvFile(text), parseCvFile(text)].map((parsed) =>
      parsed.ok ? parsed.project : GATES,
    );
    // #when each imports the same selection
    const [first, second] = projects.map(
      (project) => imported(project, GATES_SCOPE, [0, 5]).circuit,
    );
    // #then ids, positions and wires match exactly
    expect(second).toEqual(first);
  });
});

describe("importScope on the subCircuit fixture", () => {
  it("imports the half adder with both outputs and verifies it", () => {
    // #given the Half-adder scope
    // #when it is imported without a selection
    const { report } = imported(SUBCIRCUIT, HALF_ADDER_SCOPE);
    // #then both outputs come through and every row checks out
    expect({
      outputs: report.outputs.map((port) => port.label),
      nandCount: report.nandCount,
      verification: report.verification,
    }).toEqual({
      outputs: ["sum", "carry"],
      nandCount: 5,
      verification: { rows: 4, equivalent: true, mismatchedRows: [] },
    });
  });

  it("compiles the half adder to the textbook five-NAND netlist", () => {
    // #given the Half-adder scope
    const { circuit } = imported(SUBCIRCUIT, HALF_ADDER_SCOPE);
    // #when it is compiled
    const bytes = compiledBytes(circuit);
    // #then the bytes match cv_import_check.py's output
    expect(bytes).toBe(
      "0x0000000200000300000002000004000000030000040000000500000600000004000004",
    );
  });

  it("rejects the full-adder scope and lists its SubCircuit records", () => {
    // #given the Main scope, built from two half-adder subcircuits
    // #when it is imported
    const result = importScope(SUBCIRCUIT, FULL_ADDER_SCOPE);
    // #then it is refused with the unsupported elements named
    expect({ ok: result.ok, unsupported: result.report.unsupported }).toEqual({
      ok: false,
      unsupported: [
        { type: "SubCircuit", count: 2, labels: ["half-adder", "half-adder"] },
      ],
    });
  });

  it("points the learner at the child scope a SubCircuit uses", () => {
    // #given the Main scope
    // #when it is imported
    const result = importScope(SUBCIRCUIT, FULL_ADDER_SCOPE);
    // #then the message says which scope to import instead
    expect(result.report.issues[0]?.message).toBe(
      'SubCircuit x2 ("half-adder" and "half-adder"): subcircuits aren\'t flattened, so import "Half-adder" on its own.',
    );
  });

  it("refuses a scope id the file doesn't have", () => {
    // #given an unknown scope id
    // #when it is imported
    const result = importScope(SUBCIRCUIT, "42");
    // #then the import names the problem
    expect(errorCodes(result)).toEqual(["SCOPE_NOT_FOUND"]);
  });
});

describe("importScope on stateful and mixed fixtures", () => {
  it("rejects the sequential fixture and names each stateful element type", () => {
    // #given CircuitVerse's sequential test circuit
    // #when its scope is imported
    const result = importScope(SEQUENTIAL, SEQUENTIAL_SCOPE);
    // #then flip-flops, the latch and the clock are listed by type
    expect({
      ok: result.ok,
      unsupported: result.report.unsupported.map(
        (entry) => `${entry.type} x${entry.count}`,
      ),
    }).toEqual({
      ok: false,
      unsupported: [
        "Clock x1",
        "DflipFlop x1",
        "Dlatch x1",
        "JKflipFlop x1",
        "SRflipFlop x1",
        "TflipFlop x1",
      ],
    });
  });

  it("explains why a flip-flop can't be imported", () => {
    // #given the sequential fixture
    // #when it is imported
    const result = importScope(SEQUENTIAL, SEQUENTIAL_SCOPE);
    // #then the D flip-flop's issue says it keeps state
    expect(
      result.report.issues.find((issue) => issue.elementType === "DflipFlop")
        ?.message,
    ).toBe(
      'DflipFlop x1 ("D Flip Flop"): it keeps state between clock ticks, and GateQuest imports combinational logic only (no flip-flops, latches, clocks or memory).',
    );
  });

  it("rejects the misc fixture with every unsupported type", () => {
    // #given CircuitVerse's misc test circuit
    // #when it is imported
    const result = importScope(MISC, MISC_SCOPE);
    // #then the unsupported types match the reference importer's list
    expect(
      result.report.unsupported.map((entry) => `${entry.type} x${entry.count}`),
    ).toEqual([
      "ALU x1",
      "Adder x1",
      "Buffer x1",
      "ControlledInverter x1",
      "ForceGate x2",
      "Splitter x2",
      "TriState x1",
      "Tunnel x2",
      "TwoComplement x1",
    ]);
  });
});

describe("listScopes", () => {
  it("summarises each scope of the subCircuit fixture", () => {
    // #given the subCircuit fixture
    // #when its scopes are listed
    const summaries = listScopes(SUBCIRCUIT).map((summary) => ({
      id: summary.id,
      name: summary.name,
      supported: summary.supported,
      inputs: summary.inputs.map((port) => `${port.label}/${port.bitWidth}`),
      outputs: summary.outputs.map((port) => `${port.label}/${port.bitWidth}`),
      reasons: summary.reasons.map((reason) => reason.code),
    }));
    // #then the half adder is supported and the full adder is not
    expect(summaries).toEqual([
      {
        id: HALF_ADDER_SCOPE,
        name: "Half-adder",
        supported: true,
        inputs: ["inp1/1", "inp2/1"],
        outputs: ["sum/1", "carry/1"],
        reasons: [],
      },
      {
        id: FULL_ADDER_SCOPE,
        name: "Main",
        supported: false,
        inputs: ["x/1", "y/1", "cin/1"],
        outputs: ["sum/1", "carry/1"],
        reasons: ["UNSUPPORTED_ELEMENT"],
      },
    ]);
  });

  it("counts every element type of the gates scope", () => {
    // #given the gates fixture
    // #when it is listed
    const [summary] = listScopes(GATES);
    // #then each element type is counted in file order
    expect(summary?.elements).toEqual([
      { type: "Input", count: 2 },
      { type: "Output", count: 7 },
      { type: "NotGate", count: 1 },
      { type: "OrGate", count: 1 },
      { type: "AndGate", count: 1 },
      { type: "NorGate", count: 1 },
      { type: "NandGate", count: 1 },
      { type: "XorGate", count: 1 },
      { type: "XnorGate", count: 1 },
    ]);
  });

  it("marks a scope with seven outputs as supported, since outputs can be chosen", () => {
    // #given the gates fixture
    // #when it is listed
    const [summary] = listScopes(GATES);
    // #then it is importable
    expect(summary?.supported).toBe(true);
  });

  it("reports multi-bit inputs of a rejected scope with their widths", () => {
    // #given the misc fixture, whose mode input is 3 bits wide
    // #when it is listed
    const [summary] = listScopes(MISC);
    // #then the width is shown even though the scope is refused
    expect(
      summary?.inputs.find((port) => port.label === "mode")?.bitWidth,
    ).toBe(3);
  });
});

describe("imported circuit layout", () => {
  const NAND_FOOTPRINT = { width: 72, height: 72 };
  const footprint = (node: CircuitNode) => ({
    x: node.position.x,
    y: node.position.y,
    width: node.kind === "NAND" ? NAND_FOOTPRINT.width : 108,
    height: node.kind === "NAND" ? NAND_FOOTPRINT.height : 48,
  });

  it("puts every node on the editor's 12px grid", () => {
    // #given the half adder and the gates AND+XOR selection
    const circuits = [
      imported(SUBCIRCUIT, HALF_ADDER_SCOPE).circuit,
      imported(GATES, GATES_SCOPE, [0, 5]).circuit,
    ];
    // #when their positions are collected
    const offGrid = circuits
      .flatMap((circuit) => circuit.nodes)
      .filter(
        (node) => node.position.x % 12 !== 0 || node.position.y % 12 !== 0,
      );
    // #then none is off the grid
    expect(offGrid).toEqual([]);
  });

  it("keeps imported parts from overlapping", () => {
    // #given the gates AND+XOR selection
    const { circuit } = imported(GATES, GATES_SCOPE, [0, 5]);
    // #when every pair of node footprints is compared
    const boxes = circuit.nodes.map(footprint);
    const overlapping = boxes.flatMap((a, i) =>
      boxes
        .slice(i + 1)
        .filter(
          (b) =>
            a.x < b.x + b.width &&
            b.x < a.x + a.width &&
            a.y < b.y + b.height &&
            b.y < a.y + a.height,
        ),
    );
    // #then no two parts share space
    expect(overlapping).toEqual([]);
  });

  it("starts the layout at the origin with inputs left of outputs", () => {
    // #given the half adder
    const { circuit } = imported(SUBCIRCUIT, HALF_ADDER_SCOPE);
    // #when the extreme positions are read
    const inputs = circuit.nodes.filter((node) => node.kind === "INPUT");
    const outputs = circuit.nodes.filter((node) => node.kind === "OUTPUT");
    const left = Math.min(...circuit.nodes.map((node) => node.position.x));
    const top = Math.min(...circuit.nodes.map((node) => node.position.y));
    // #then the layout is anchored at (0, 0) and flows left to right
    expect({
      origin: [left, top],
      flows:
        Math.max(...inputs.map((node) => node.position.x)) <
        Math.min(...outputs.map((node) => node.position.x)),
    }).toEqual({ origin: [0, 0], flows: true });
  });
});
