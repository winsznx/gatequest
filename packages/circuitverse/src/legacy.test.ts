import { truthTable } from "@gatequest/logic";
import { describe, expect, it } from "vitest";
import { fixtureJson, GATES_SCOPE, legacyFixture } from "./fixtures/load";
import { importScope } from "./import";
import type { JsonObject } from "./json";
import type { ImportResult } from "./report";
import {
  omit,
  pinMap,
  projectOf,
  recordOf,
  stringifyNumbers,
  type TestScope,
  testProject,
  testScope,
} from "./test-projects";

const AND_TABLE = [[0], [0], [0], [1]];

/** A, B -> "AND" -> Y, on scope id 7. */
function andScope(extend?: (scope: TestScope) => void): JsonObject {
  const scope = testScope({ id: 7, name: "AND" });
  const a = scope.input("A");
  const b = scope.input("B");
  scope.output("Y", scope.gate("AndGate", [a, b], { label: "AND" }));
  extend?.(scope);
  return scope.build();
}

function importAnd(scope: JsonObject): ImportResult {
  return importScope(projectOf(testProject([scope])), "7");
}

function errors(result: ImportResult): string[] {
  return result.report.issues
    .filter((issue) => issue.severity === "error")
    .map((issue) => `${issue.code}: ${issue.message}`);
}

function outputsOf(result: ImportResult): unknown {
  return result.ok
    ? truthTable(result.circuit).map((row) => row.outputs)
    : errors(result);
}

describe("lenient legacy reading", () => {
  it("accepts bit widths, input sizes, node indexes and node types written as strings", () => {
    // #given an AND scope where every number is a digit string
    const document = stringifyNumbers(testProject([andScope()]));
    // #when it is imported
    const result = importScope(projectOf(document), "7");
    // #then it reads exactly like the numeric original
    expect(outputsOf(result)).toEqual(AND_TABLE);
  });

  it("imports CircuitVerse's gates fixture with every number as a string like the original", () => {
    // #given the gates fixture, once as saved and once with numeric strings
    const original = legacyFixture("gates-circuitdata.json");
    const stringly = projectOf(
      stringifyNumbers(fixtureJson("gates-circuitdata.json")),
    );
    // #when both import the XOR output
    const results = [original, stringly].map((project) =>
      importScope(project, GATES_SCOPE, { outputs: [5] }),
    );
    // #then circuits and reports are identical
    expect(results[1]).toEqual(results[0]);
  });

  it("tolerates the loose top-level and scope fields real files have", () => {
    // #given no projectId, orderedTabs, verilogMetadata or restrictedCircuitElementsUsed, and timePeriod as a string
    const scope = omit(andScope(), [
      "verilogMetadata",
      "restrictedCircuitElementsUsed",
    ]);
    const document = {
      ...omit(testProject([scope]), ["projectId", "orderedTabs"]),
      timePeriod: "50",
    };
    // #when it is imported
    const result = importScope(projectOf(document), "7");
    // #then the missing keys don't matter
    expect(outputsOf(result)).toEqual(AND_TABLE);
  });

  it("gives a scope without an id a positional one", () => {
    // #given a scope with no id
    const document = testProject([omit(andScope(), ["id"])]);
    // #when it is parsed
    const project = projectOf(document);
    // #then it can still be selected
    expect(project.scopes.map((scope) => scope.id)).toEqual(["scope-1"]);
  });

  it("reads SubCircuit pins from inputNodes and outputNodes, which have no customData", () => {
    // #given a SubCircuit record pointing at a node past the end of allNodes
    const scope = andScope((builder) =>
      builder.record("SubCircuit", {
        x: 0,
        y: 0,
        id: "7",
        label: "child",
        labelDirection: "UP",
        inputNodes: [999],
        outputNodes: [],
        version: "2.0",
      }),
    );
    // #when it is imported
    const result = importAnd(scope);
    // #then the SubCircuit's own pin list was read
    expect(errors(result)).toEqual([
      "NODE_OUT_OF_RANGE: SubCircuit[0].inputNodes[0] points to node 999, but allNodes has only 6 entries.",
    ]);
  });

  it("treats a -1 pin index on a gate input as an unconnected pin", () => {
    // #given the AND gate's second input saved as -1
    const scope = andScope();
    pinMap(recordOf(scope, "AndGate", 0)).inp = [2, -1];
    // #when it is imported
    const result = importAnd(scope);
    // #then the unconnected pin is named
    expect(errors(result)).toEqual([
      'UNCONNECTED_PIN: "AND" (AndGate[0]) input 2 has no saved node (index -1), so the pin is unconnected. Wire it in CircuitVerse and export again.',
    ]);
  });

  it("refuses two elements that claim the same node", () => {
    // #given the output's pin saved as the AND gate's second input node
    const scope = andScope();
    pinMap(recordOf(scope, "Output", 0)).inp1 = 3;
    // #when it is imported
    const result = importAnd(scope);
    // #then the shared node is reported
    expect(errors(result)).toEqual([
      "DUPLICATE_NODE_CLAIM: Node 3 is claimed by both AndGate[0].inp[1] and Output[0].inp1. Each pin needs its own node, so these elements would be wired together by accident.",
    ]);
  });

  it("does not read a boolean as a node index", () => {
    // #given a pin index saved as true
    const scope = andScope();
    pinMap(recordOf(scope, "AndGate", 0)).inp = [2, true];
    // #when it is imported
    const result = importAnd(scope);
    // #then it is refused as a bad number
    expect(errors(result)).toEqual([
      "INVALID_NUMBER: AndGate[0].inp[1] should be a node index but is true.",
    ]);
  });

  it("refuses a gate whose saved input count disagrees with its pins", () => {
    // #given an AND gate that claims three inputs but saves two
    const scope = testScope({ id: 7, name: "AND" });
    const a = scope.input("A");
    const b = scope.input("B");
    scope.output(
      "Y",
      scope.gate("AndGate", [a, b], { label: "AND", inputSize: "3" }),
    );
    // #when it is imported
    const result = importAnd(scope.build());
    // #then the mismatch is named
    expect(errors(result)).toEqual([
      'GATE_INPUT_COUNT: "AND" (AndGate[0]) says it has 3 inputs but saves 2 input pins.',
    ]);
  });

  it("counts annotations and skips them with a notice", () => {
    // #given an AND scope with a Text annotation
    const scope = andScope((builder) =>
      builder.record("Text", {
        x: 0,
        y: -40,
        objectType: "Text",
        label: "note",
        customData: { constructorParamaters: ["RIGHT", "Hello"], nodes: {} },
      }),
    );
    // #when it is imported
    const result = importAnd(scope);
    // #then the annotation is listed as ignored and the import goes ahead
    expect({
      ok: result.ok,
      ignored: result.report.ignored,
      notices: result.report.issues.map((issue) => issue.message),
    }).toEqual({
      ok: true,
      ignored: [{ type: "Text", count: 1, labels: ["note"] }],
      notices: ["Ignored Text x1: annotations carry no logic."],
    });
  });

  it("skips scope keys that aren't element lists with a notice", () => {
    // #given a scope with a stray string key
    const scope = { ...andScope(), comment: "made by hand" };
    // #when it is imported
    const result = importAnd(scope);
    // #then the key is named and the import goes ahead
    expect({
      ok: result.ok,
      notices: result.report.issues.map((issue) => issue.message),
    }).toEqual({
      ok: true,
      notices: [
        'Ignored scope key "comment" because it isn\'t an element list.',
      ],
    });
  });
});
