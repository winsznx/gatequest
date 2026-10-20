import { MACHINES, MISSIONS } from "@gatequest/content";
import { applyCommand, checkMission } from "@gatequest/logic";
import { describe, expect, it } from "vitest";
import {
  expectationPhrase,
  failingRowHint,
  hintProgress,
  joinWords,
} from "./hints";
import { machinePorts } from "./mission-machine";

function mission(id: string): (typeof MISSIONS)[number] {
  const found = MISSIONS.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`no mission ${id}`);
  return found;
}

describe("failingRowHint", () => {
  it("names the first failing row in the machine's words", () => {
    // #given a loading gate wired through a single NAND, the opposite of AND on every row
    const loadingGate = mission("loading-gate");
    const nandOnly = applyCommand(loadingGate.solution, {
      type: "batch",
      commands: [
        { type: "disconnect", wireId: "wire-5" },
        {
          type: "connect",
          wire: {
            id: "wire-9",
            from: { node: "nand-1", pin: "out" },
            to: { node: "out-0", pin: "in" },
          },
        },
      ],
    });
    const check = checkMission(nandOnly, loadingGate.expected);
    const ports = machinePorts(MACHINES["loading-gate"]);
    // #when
    const hint = failingRowHint(check, ports.inputs, ports.outputs);
    // #then
    expect(hint).toBe(
      "With Sensor A=0 and Sensor B=0 the gate should stay shut; your circuit gives 1.",
    );
  });

  it("matches the brief's example when only the last row fails", () => {
    // #given a gate that never opens
    const loadingGate = mission("loading-gate");
    const check = checkMission(loadingGate.solution, [[0], [0], [0], [1]]);
    const ports = machinePorts(MACHINES["loading-gate"]);
    const neverOpens = {
      ...check,
      rows: check.rows.map((row) =>
        row.index === 3 ? { ...row, outputs: [0 as const], pass: false } : row,
      ),
      firstFailingIndex: 3,
    };
    // #when
    const hint = failingRowHint(neverOpens, ports.inputs, ports.outputs);
    // #then
    expect(hint).toBe(
      "With Sensor A=1 and Sensor B=1 the gate should open; your circuit gives 0.",
    );
  });

  it("says when nothing reaches the output", () => {
    // #given the press starter, with nothing wired
    const press = mission("press");
    const check = checkMission(press.starter, press.expected);
    const ports = machinePorts(MACHINES.press);
    // #when
    const hint = failingRowHint(check, ports.inputs, ports.outputs);
    // #then
    expect(hint).toBe(
      "With Guard closed=0, Left button=0 and Right button=0 the press should hold; your circuit gives no signal, so something on the way to the output is not connected.",
    );
  });

  it("is null when every case passes", () => {
    // #given
    const diverter = mission("diverter");
    const check = checkMission(diverter.solution, diverter.expected);
    const ports = machinePorts(MACHINES.diverter);
    // #when
    const hint = failingRowHint(check, ports.inputs, ports.outputs);
    // #then
    expect(hint).toBeNull();
  });
});

describe("expectationPhrase", () => {
  it("falls back to the output label for machines without words", () => {
    // #given
    const port = { name: "lamp0", label: "Sum" };
    // #when
    const phrase = expectationPhrase(port, 1);
    // #then
    expect(phrase).toBe("Sum should read 1");
  });
});

describe("joinWords", () => {
  it("lists with commas and a final and", () => {
    expect(joinWords([])).toBe("");
    expect(joinWords(["A"])).toBe("A");
    expect(joinWords(["A", "B"])).toBe("A and B");
    expect(joinWords(["A", "B", "C"])).toBe("A, B and C");
  });
});

describe("hintProgress", () => {
  const hints = ["first", "second", "third", "the answer"];

  it("starts with nothing shown and a conceptual hint next", () => {
    // #when
    const progress = hintProgress(hints, 0, false);
    // #then
    expect(progress).toEqual({
      shown: [],
      remaining: 3,
      solution: "the answer",
      solutionShown: false,
      next: "hint",
    });
  });

  it("never reveals the solution as an ordinary hint", () => {
    // #when
    const progress = hintProgress(hints, 10, false);
    // #then
    expect(progress.shown).toEqual(["first", "second", "third"]);
    expect(progress.next).toBe("solution");
    expect(progress.solutionShown).toBe(false);
  });

  it("is done once the solution is open", () => {
    // #when
    const progress = hintProgress(hints, 3, true);
    // #then
    expect(progress.next).toBe("none");
    expect(progress.solutionShown).toBe(true);
  });

  it("offers the solution straight away when it is the only hint", () => {
    expect(hintProgress(["the answer"], 0, false).next).toBe("solution");
  });

  it("has nothing to offer without hints", () => {
    expect(hintProgress([], 0, false)).toEqual({
      shown: [],
      remaining: 0,
      solution: null,
      solutionShown: false,
      next: "none",
    });
  });
});
