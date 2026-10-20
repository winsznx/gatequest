import { truthTable } from "@gatequest/logic";
import { describe, expect, it } from "vitest";
import { LIGHTS_7400_SCOPE, legacyFixture } from "./fixtures/load";
import { importScope, listScopes } from "./import";
import { isJsonObject, type JsonObject } from "./json";
import type { ImportResult } from "./report";
import {
  omit,
  pinMap,
  projectOf,
  recordOf,
  testProject,
  testScope,
} from "./test-projects";

const LIGHTS = legacyFixture("lights.json");

function importOnly(scope: JsonObject, outputs?: number[]): ImportResult {
  return importScope(
    projectOf(testProject([scope])),
    "1",
    outputs ? { outputs } : {},
  );
}

function issuesOf(
  result: ImportResult,
  severity: "error" | "notice",
): string[] {
  return result.report.issues
    .filter((issue) => issue.severity === severity)
    .map((issue) => `${issue.code}: ${issue.message}`);
}

function tableOf(result: ImportResult): unknown {
  return result.ok
    ? truthTable(result.circuit).map((row) => row.outputs)
    : issuesOf(result, "error");
}

describe("problems outside the selected outputs' logic cone", () => {
  it("imports three of the four NAND outputs of lights.json's 7400 scope", () => {
    // #given the Editor's Pick whose NandGate[3] has an unwired second input
    // #when each output is imported on its own
    const verdicts = [0, 1, 2, 3].map(
      (output) =>
        importScope(LIGHTS, LIGHTS_7400_SCOPE, { outputs: [output] }).ok,
    );
    // #then only the output fed by the broken gate is refused
    expect(verdicts).toEqual([true, true, true, false]);
  });

  it("lists the 7400 scope as importable", () => {
    // #given the same project
    // #when its scopes are listed
    const summary = listScopes(LIGHTS).find(
      (scope) => scope.id === LIGHTS_7400_SCOPE,
    );
    // #then the scope can be picked
    expect({
      supported: summary?.supported,
      reasons: summary?.reasons,
    }).toEqual({ supported: true, reasons: [] });
  });

  it("names the floating pin as a notice when it lies outside the import", () => {
    // #given output 3 of the 7400 scope, a NAND of inputs 1 and 2
    // #when it is imported
    const result = importScope(LIGHTS, LIGHTS_7400_SCOPE, { outputs: [0] });
    // #then it is a NAND, and the broken gate elsewhere is a notice, not an error
    expect({
      table: tableOf(result),
      floating: issuesOf(result, "notice").filter((issue) =>
        issue.startsWith("FLOATING_INPUT"),
      ),
    }).toEqual({
      table: [[1], [1], [1], [0]],
      floating: [
        "FLOATING_INPUT: Not part of the selected outputs, so it was left out: NandGate[3] input 2 isn't driven by anything (a floating input), so CircuitVerse leaves its value undefined. Wire it in CircuitVerse and export again.",
      ],
    });
  });

  it("still refuses the output whose cone holds the floating pin", () => {
    // #given output 11, fed by NandGate[3]
    // #when it is imported
    const result = importScope(LIGHTS, LIGHTS_7400_SCOPE, { outputs: [3] });
    // #then the floating pin is the error
    expect(issuesOf(result, "error")).toEqual([
      "FLOATING_INPUT: NandGate[3] input 2 isn't driven by anything (a floating input), so CircuitVerse leaves its value undefined. Wire it in CircuitVerse and export again.",
    ]);
  });

  it("imports past a spare gate with a floating input", () => {
    // #given Y = AND(A, B) and a spare OR whose second input is wired to nothing
    const scope = testScope();
    const a = scope.input("A");
    const b = scope.input("B");
    scope.output("Y", scope.gate("AndGate", [a, b], { label: "AND" }));
    scope.gate("OrGate", [a, null], { label: "SPARE" });
    // #when Y is imported
    const result = importOnly(scope.build());
    // #then it is an AND
    expect(tableOf(result)).toEqual([[0], [0], [0], [1]]);
  });

  it("imports one output while two other gates drive the same wire", () => {
    // #given Z = NOT A, and an AND and an OR whose outputs are shorted into Y
    const scope = testScope();
    const a = scope.input("A");
    const b = scope.input("B");
    const and = scope.gate("AndGate", [a, b], { label: "AND" });
    const or = scope.gate("OrGate", [a, b], { label: "OR" });
    scope.connect(and, or);
    scope.output("Y", and);
    scope.output("Z", scope.gate("NotGate", [a], { label: "NOT" }));
    const built = scope.build();
    // #when Z alone, then Y alone, is imported
    const z = importOnly(built, [1]);
    const y = importOnly(built, [0]);
    // #then Z is a NOT with the short named as a notice, and Y is refused for contention
    expect({
      z: tableOf(z),
      zContention: issuesOf(z, "notice").filter((issue) =>
        issue.startsWith("CONTENTION"),
      ).length,
      y: issuesOf(y, "error"),
    }).toEqual({
      z: [[1], [0]],
      zContention: 1,
      y: [
        'CONTENTION: "AND" (AndGate[0]) and "OR" (OrGate[0]) drive the same wire into "Y" (Output[0]) input. CircuitVerse reports this as contention. Keep one driver per wire and export again.',
      ],
    });
  });

  it("imports past an unwired spare Output and a multi-bit Input nothing uses", () => {
    // #given Y = NOT A, a spare Output wired to nothing and an 8-bit Input on its own
    const scope = testScope();
    const a = scope.input("A");
    scope.input("BUS", { bitWidth: 8 });
    scope.output("Y", scope.gate("NotGate", [a], { label: "NOT" }));
    scope.output("SPARE", null);
    const built = scope.build();
    // #when Y is imported
    const result = importOnly(built, [0]);
    // #then it is a NOT, and both problems are notices
    expect({
      table: tableOf(result),
      codes: result.report.issues
        .filter((issue) => issue.severity === "notice")
        .map((issue) => issue.code)
        .toSorted(),
    }).toEqual({
      table: [[1], [0]],
      codes: ["FLOATING_INPUT", "MULTI_BIT"],
    });
  });

  it("refuses a cone whose wire is also driven by a gate that can't be read", () => {
    // #given Y = NOT A, where a gate with a missing input pin list also drives A's wire
    const scope = testScope();
    const a = scope.input("A");
    const broken = scope.gate("AndGate", [a, a], { label: "BROKEN" });
    scope.connect(broken, a);
    scope.output("Y", scope.gate("NotGate", [a], { label: "NOT" }));
    const built = scope.build();
    const gate = recordOf(built, "AndGate", 0);
    if (isJsonObject(gate.customData)) {
      gate.customData.nodes = omit(pinMap(gate), ["inp"]);
    }
    // #when Y is imported
    const result = importOnly(built);
    // #then the broken gate is the error, since it drives the cone
    expect(issuesOf(result, "error")).toEqual([
      'MALFORMED_ELEMENT: "BROKEN" (AndGate[0]) has no list of input pins (customData.nodes.inp), so it can\'t be read.',
    ]);
  });
});
