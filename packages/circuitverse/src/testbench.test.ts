import { describe, expect, it } from "vitest";
import { replayTestbench } from "./import";
import type { CvProject, TestbenchReplay } from "./report";
import { projectOf, testProject, testScope } from "./test-projects";

/** Y = AND(A, B) on scope id 1, with the labels given. */
function andProject(
  labels: { a?: string; b?: string; y?: string } = {},
): CvProject {
  const scope = testScope();
  const a = scope.input(labels.a ?? "A");
  const b = scope.input(labels.b ?? "B");
  scope.output(
    labels.y ?? "Y",
    scope.gate("AndGate", [a, b], { label: "AND" }),
  );
  return projectOf(testProject([scope.build()]));
}

interface Column {
  label: string;
  values: (string | number)[];
  bitWidth?: number | string;
}

function column(
  label: string,
  values: (string | number)[],
  bitWidth: number | string = 1,
): Column {
  return { label, bitWidth, values };
}

function testData(
  ...groups: { inputs: Column[]; outputs: Column[]; n: number }[]
): unknown {
  return {
    type: "comb",
    groups: groups.map((group, k) => ({ label: `Group ${k + 1}`, ...group })),
  };
}

const AND_ROWS = testData({
  inputs: [
    column("A", ["0", "1", "0", "1"]),
    column("B", ["0", "0", "1", "1"]),
  ],
  outputs: [column("Y", ["0", "0", "0", "1"])],
  n: 4,
});

function summary(replay: TestbenchReplay): unknown {
  return replay.ok
    ? { rows: replay.rows, passed: replay.passed }
    : replay.issues.map((issue) => `${issue.code}: ${issue.message}`);
}

describe("replaying a testbench the way CircuitVerse runs it", () => {
  it("passes every row of a correct testbench", () => {
    // #given an AND scope and its truth table as a testbench
    // #when it is replayed
    const replay = replayTestbench(andProject(), "1", AND_ROWS);
    // #then all four rows pass
    expect(summary(replay)).toEqual({ rows: 4, passed: 4 });
  });

  it("matches labels after trimming them, as CircuitVerse does", () => {
    // #given an Input labelled "A " with a space, and a testbench column labelled "A"
    // #when it is replayed
    const replay = replayTestbench(andProject({ a: "A " }), "1", AND_ROWS);
    // #then the column binds to the input
    expect(summary(replay)).toEqual({ rows: 4, passed: 4 });
  });

  it("fails every row whose expected value is saved as a number, since CircuitVerse compares text", () => {
    // #given the AND testbench with the expected outputs saved as numbers
    const numeric = testData({
      inputs: [column("A", [0, 1, 0, 1]), column("B", [0, 0, 1, 1])],
      outputs: [column("Y", [0, 0, 0, 1])],
      n: 4,
    });
    // #when it is replayed
    const replay = replayTestbench(andProject(), "1", numeric);
    // #then the numeric inputs work and no row passes
    expect(summary(replay)).toEqual({ rows: 4, passed: 0 });
  });

  it('fails a row whose expected value is padded, as dec2bin gives "1" for a 1-bit output', () => {
    // #given an expected value of "01" in the last row
    const padded = testData({
      inputs: [
        column("A", ["0", "1", "0", "1"]),
        column("B", ["0", "0", "1", "1"]),
      ],
      outputs: [column("Y", ["0", "0", "0", "01"])],
      n: 4,
    });
    // #when it is replayed
    const replay = replayTestbench(andProject(), "1", padded);
    // #then that row fails
    expect(summary(replay)).toEqual({ rows: 4, passed: 3 });
  });

  it("keeps an input a later group leaves out at its last value, not its saved one", () => {
    // #given group 1 ending with A = 1, and group 2 setting only B
    const carried = testData(
      {
        inputs: [column("A", ["1"]), column("B", ["0"])],
        outputs: [column("Y", ["0"])],
        n: 1,
      },
      { inputs: [column("B", ["1"])], outputs: [column("Y", ["1"])], n: 1 },
    );
    // #when it is replayed
    const replay = replayTestbench(andProject(), "1", carried);
    // #then group 2 sees A = 1 and passes
    expect(summary(replay)).toEqual({ rows: 2, passed: 2 });
  });

  it("refuses a circuit that uses one label for two of its inputs and outputs", () => {
    // #given an Output labelled like an Input
    // #when the testbench is replayed
    const replay = replayTestbench(andProject({ y: "A" }), "1", AND_ROWS);
    // #then it is refused as CircuitVerse's validate() refuses it
    expect(summary(replay)).toEqual([
      'TESTBENCH_INVALID: This testbench can\'t be replayed: the circuit labels more than one input or output "A", and CircuitVerse refuses to run a testbench then.',
    ]);
  });

  it("refuses a column whose bit width isn't the number 1", () => {
    // #given the B column with its bit width saved as the string "1"
    const stringWidth = testData({
      inputs: [column("A", ["0", "1"]), column("B", ["0", "1"], "1")],
      outputs: [column("Y", ["0", "1"])],
      n: 2,
    });
    // #when it is replayed
    const replay = replayTestbench(andProject(), "1", stringWidth);
    // #then CircuitVerse's bit-width check is named
    expect(summary(replay)).toEqual([
      'TESTBENCH_INVALID: This testbench can\'t be replayed: the testbench gives "B" a bit width of "1", and CircuitVerse only matches a 1-bit input with the number 1.',
    ]);
  });
});
