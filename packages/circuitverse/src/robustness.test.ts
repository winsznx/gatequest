import { validate } from "@gatequest/logic";
import { describe, expect, it } from "vitest";
import { importScope, listScopes } from "./import";
import { COORDINATE_LIMIT, type JsonObject, readCoordinate } from "./json";
import { parseCvFile } from "./legacy";
import type { CvProject, ImportResult } from "./report";
import {
  pinMap,
  projectOf,
  recordOf,
  testProject,
  testScope,
} from "./test-projects";

/** A, B -> "AND" -> Y on scope id 1, the half of a half adder every test here bends. */
function andScope(): JsonObject {
  const scope = testScope();
  const a = scope.input("A");
  const b = scope.input("B");
  scope.output("Y", scope.gate("AndGate", [a, b], { label: "AND" }));
  return scope.build();
}

function errors(result: ImportResult): string[] {
  return result.report.issues
    .filter((issue) => issue.severity === "error")
    .map((issue) => `${issue.code}: ${issue.message}`);
}

/** The project's text with `marker` (a JSON string) replaced by raw JSON that JSON.stringify can't produce. */
function projectWith(
  scope: JsonObject,
  marker: string,
  raw: string,
): CvProject {
  const text = JSON.stringify(testProject([scope])).replace(
    JSON.stringify(marker),
    raw,
  );
  const parsed = parseCvFile(text);
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.project;
}

describe("values nested deeper than JSON.stringify can recurse", () => {
  const DEPTH = 20_000;
  const deep = `${"[".repeat(DEPTH)}0${"]".repeat(DEPTH)}`;

  it("lists the scope with the bad pin named instead of throwing", () => {
    // #given an Output whose pin index is a list nested 20,000 deep
    const scope = andScope();
    pinMap(recordOf(scope, "Output", 0)).inp1 = "deep pin";
    const project = projectWith(scope, "deep pin", deep);
    // #when its scopes are listed
    const [summary] = listScopes(project);
    // #then the pin is reported as a list
    expect(summary?.reasons.map((reason) => reason.message)).toEqual([
      "Output[0].inp1[0] should be a node index but is a list.",
    ]);
  });

  it("refuses the import with the same reason", () => {
    // #given the same project
    const scope = andScope();
    pinMap(recordOf(scope, "Output", 0)).inp1 = "deep pin";
    const project = projectWith(scope, "deep pin", deep);
    // #when the scope is imported
    const result = importScope(project, "1");
    // #then it is refused, not thrown
    expect(errors(result)).toEqual([
      "INVALID_NUMBER: Output[0].inp1[0] should be a node index but is a list.",
    ]);
  });

  it("reports anything the importer throws as an issue, so a caller rendering a list never crashes", () => {
    // #given a scope whose data throws when it is read
    const data: JsonObject = {};
    Object.defineProperty(data, "allNodes", {
      enumerable: true,
      get(): never {
        throw new RangeError("Maximum call stack size exceeded");
      },
    });
    const project: CvProject = {
      layout: "legacy",
      name: null,
      focussedCircuit: null,
      scopes: [{ id: "1", name: "Main", data }],
    };
    // #when it is listed and imported
    const [summary] = listScopes(project);
    const result = importScope(project, "1");
    // #then both say what happened
    const expected = [
      "INTERNAL_ERROR: The importer stopped on something in this circuit it didn't expect (RangeError: Maximum call stack size exceeded). Nothing was imported. This is an importer bug.",
    ];
    expect({
      listed: summary?.reasons.map(
        (reason) => `${reason.code}: ${reason.message}`,
      ),
      imported: errors(result),
    }).toEqual({ listed: expected, imported: expected });
  });
});

describe("extreme saved coordinates", () => {
  it("keeps every imported part on the grid, finite and apart", () => {
    // #given the AND gate saved at x = 1e308
    const scope = andScope();
    recordOf(scope, "AndGate", 0).x = 1e308;
    // #when the scope is imported
    const result = importScope(projectOf(testProject([scope])), "1");
    if (!result.ok) throw new Error(errors(result).join(" "));
    const boxes = result.circuit.nodes.map((node) => ({
      id: node.id,
      ...node.position,
      width: 72,
      height: 48,
    }));
    const overlapping = boxes.flatMap((a, i) =>
      boxes
        .slice(i + 1)
        .filter(
          (b) =>
            a.x < b.x + b.width &&
            b.x < a.x + a.width &&
            a.y < b.y + b.height &&
            b.y < a.y + a.height,
        )
        .map((b) => `${a.id}/${b.id}`),
    );
    // #then positions are grid integers, nothing overlaps and the circuit is valid
    expect({
      offGrid: boxes.filter(
        (box) =>
          !Number.isSafeInteger(box.x) ||
          !Number.isSafeInteger(box.y) ||
          box.x % 12 !== 0 ||
          box.y % 12 !== 0,
      ),
      overlapping,
      invalid: validate(result.circuit).filter(
        (issue) => issue.severity === "error",
      ),
    }).toEqual({ offGrid: [], overlapping: [], invalid: [] });
  });

  it("holds coordinates to the range the layout can work with", () => {
    // #given saved coordinates far out, as strings and numbers, and ones that aren't numbers
    const saved = [1e308, -1e300, "9e99", "12.5", 40, "x", null];
    // #when they are read
    const read = saved.map(readCoordinate);
    // #then large values stop at the limit and the rest read as before
    expect(read).toEqual([
      COORDINATE_LIMIT,
      -COORDINATE_LIMIT,
      COORDINATE_LIMIT,
      12.5,
      40,
      0,
      0,
    ]);
  });
});

describe("bounds on what one file can make the importer do", () => {
  it("lists at most 20 issues of one code and counts the rest", () => {
    // #given a Text record listing 2,000 pin indexes past the end of allNodes
    const scope = andScope();
    const indexes = Array.from({ length: 2_000 }, (_, k) => 1_000_000 + k);
    const built = {
      ...scope,
      Text: [{ x: 0, y: 0, customData: { nodes: { pins: indexes } } }],
    };
    // #when it is imported
    const result = importScope(projectOf(testProject([built])), "1");
    const outOfRange = result.report.issues.filter(
      (issue) => issue.code === "NODE_OUT_OF_RANGE",
    );
    // #then 20 are listed and one line counts the other 1,980
    expect({
      listed: outOfRange.length,
      last: outOfRange.at(-1)?.message,
    }).toEqual({
      listed: 21,
      last: "1,980 more issues of this kind are not listed.",
    });
  });

  it("refuses a huge selection without lowering all of it", () => {
    // #given 120 outputs tapping a chain of 300 XOR gates, each output's cone far over the limit
    const scope = testScope();
    const a = scope.input("A");
    const b = scope.input("B");
    let chain = scope.gate("XorGate", [a, b]);
    for (let k = 1; k < 300; k++) {
      chain = scope.gate("XorGate", [chain, k % 2 === 0 ? a : b]);
      if (k >= 180) scope.output(`Y${k}`, chain);
    }
    // #when the scope is listed
    const [summary] = listScopes(projectOf(testProject([scope.build()])));
    // #then one reason says why, instead of one per output
    expect(summary?.reasons.map((reason) => reason.message)).toEqual([
      "This selection needs more than 256 parts in all, counting inputs, outputs and NAND gates, which is more than the workshop holds. Choose outputs that need fewer gates.",
    ]);
  });

  it("folds reasons of one kind from many outputs into one and a count", () => {
    // #given three outputs, each an AND of five different inputs
    const scope = testScope();
    const inputs = Array.from({ length: 7 }, (_, k) => scope.input(`I${k}`));
    for (const start of [0, 1, 2]) {
      scope.output(
        `Y${start}`,
        scope.gate("AndGate", inputs.slice(start, start + 5)),
      );
    }
    // #when the scope is listed
    const [summary] = listScopes(projectOf(testProject([scope.build()])));
    // #then the first reason is kept and the other two are counted
    expect(
      summary?.reasons.map((reason) => `${reason.code}: ${reason.message}`),
    ).toEqual([
      'TOO_MANY_INPUTS: "Y0" (Output[0]) depends on 5 inputs ("I0" (Input[0]), "I1" (Input[1]), "I2" (Input[2]), "I3" (Input[3]) and 1 more). GateQuest imports circuits with 1 to 4 inputs.',
      "TOO_MANY_INPUTS: 2 more issues of this kind are not listed.",
    ]);
  });
});
