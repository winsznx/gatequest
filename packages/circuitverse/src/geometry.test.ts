import { truthTable } from "@gatequest/logic";
import { describe, expect, it } from "vitest";
import { importScope } from "./import";
import type { JsonObject } from "./json";
import type { ImportResult } from "./report";
import {
  nodeAt,
  projectOf,
  type TestScope,
  testProject,
  testScope,
} from "./test-projects";

/**
 * A at (0, 0) drives node 0 at (10, 0), B at (-20, 60) drives node 1 at (-10, 60), and the
 * AND gate at (200, 0) reads them on pins at (190, -10) and (190, 10).
 */
function andScope(extend: (scope: TestScope, a: number, b: number) => void): {
  scope: TestScope;
  built: JsonObject;
} {
  const scope = testScope();
  const a = scope.input("A");
  const b = scope.input("B");
  scope.output("Y", scope.gate("AndGate", [a, b], { label: "AND" }));
  extend(scope, a, b);
  return { scope, built: scope.build() };
}

function place(built: JsonObject, node: number, x: number, y: number): void {
  const entry = nodeAt(built, node);
  entry.x = x;
  entry.y = y;
}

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

const JOINS =
  "CircuitVerse's editor joins them when it opens the file, so it wouldn't run the wiring this file saves. Move them apart in CircuitVerse and export again.";

describe("wiring CircuitVerse's editor would join on load", () => {
  it("refuses a wire bend of one net sitting on another net's pin", () => {
    // #given a bend on A's wire placed exactly on the AND gate's second input, which B drives
    let bend = -1;
    const { built } = andScope((scope, a) => {
      bend = scope.junction(a);
    });
    place(built, bend, 190, 10);
    // #when Y is imported
    const result = importOnly(built);
    // #then the touching point is named
    expect(errors(result)).toEqual([
      `AMBIGUOUS_WIRING: A wire bend (allNodes[${bend}]) and "AND" (AndGate[0]) input 2 sit at the same point (190, 10) but are saved on different wires. ${JOINS}`,
    ]);
  });

  it("refuses a pin lying strictly inside a straight wire of another net", () => {
    // #given a horizontal wire on A's net from (150, 10) to (250, 10), over the AND's second input
    let start = -1;
    let end = -1;
    const { built } = andScope((scope, a) => {
      start = scope.junction(a);
      end = scope.junction(start);
    });
    place(built, start, 150, 10);
    place(built, end, 250, 10);
    // #when Y is imported
    const result = importOnly(built);
    // #then the pin on the wire is named
    expect(errors(result)).toEqual([
      `AMBIGUOUS_WIRING: "AND" (AndGate[0]) input 2 sits on a wire of another net at (190, 10). ${JOINS}`,
    ]);
  });

  it("accepts a wire bend that sits on a pin of its own net", () => {
    // #given a bend on A's wire placed exactly on A's own output pin
    let bend = -1;
    const { built } = andScope((scope, a) => {
      bend = scope.junction(a);
    });
    place(built, bend, 10, 0);
    // #when Y is imported
    const result = importOnly(built);
    // #then it is an AND
    expect(
      result.ok
        ? truthTable(result.circuit).map((row) => row.outputs)
        : errors(result),
    ).toEqual([[0], [0], [0], [1]]);
  });

  it("only refuses the outputs whose wiring the editor would change", () => {
    // #given Y = AND(A, B), and Z = NOT C with a bend on C's wire on the NOT's output pin
    let bend = -1;
    const { built } = andScope((scope) => {
      const c = scope.input("C");
      scope.output("Z", scope.gate("NotGate", [c], { label: "NOT" }));
      bend = scope.junction(c);
    });
    // NOT is the second gate, at (240, 60); its output pin sits 20 to the right.
    place(built, bend, 260, 60);
    // #when Y and Z are imported one at a time
    const verdicts = [0, 1].map((output) => {
      const result = importOnly(built, [output]);
      return result.ok
        ? "imported"
        : errors(result).map((e) => e.split(":")[0]);
    });
    // #then Y imports and Z is refused for the touching wires
    expect(verdicts).toEqual(["imported", ["AMBIGUOUS_WIRING"]]);
  });
});
