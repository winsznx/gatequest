import type { Bit } from "@gatequest/tapeout";
import { describe, expect, it } from "vitest";
import { LogicError } from "./errors";
import { checkMission, evaluate, truthTable } from "./evaluate";
import { pinKey, pinsOf } from "./pins";
import {
  AND_TABLE,
  andCircuit,
  andModule,
  circuit,
  inputNode,
  moduleNode,
  nandNode,
  outputNode,
  wire,
  XOR_TABLE,
  xorCircuit,
  xorModule,
} from "./test-circuits";
import type { Circuit, ModuleBinding } from "./types";

const MISSION_1: Bit[][] = AND_TABLE;
const MISSION_2: Bit[][] = XOR_TABLE;

/** NAND 1 with input b left floating, driving the output. */
function floatingNand(): Circuit {
  return circuit(
    [
      inputNode("in-a", 0, "Sensor A"),
      nandNode("nand-1"),
      outputNode("out", 0, "Lamp"),
    ],
    [wire("w1", "in-a:out", "nand-1:a"), wire("w2", "nand-1:out", "out:in")],
  );
}

/** A module whose first input is Sensor A and whose second input floats. */
function floatingModule(module: ModuleBinding): Circuit {
  return circuit(
    [
      inputNode("in-a", 0, "Sensor A"),
      moduleNode("module-1", module),
      outputNode("out", 0, "Lamp"),
    ],
    [
      wire("w1", "in-a:out", "module-1:i0"),
      wire("w2", "module-1:o0", "out:in"),
    ],
  );
}

function wiredModule(module: ModuleBinding): Circuit {
  return circuit(
    [
      inputNode("in-a", 0, "Sensor A"),
      inputNode("in-b", 1, "Sensor B"),
      moduleNode("module-1", module),
      outputNode("out", 0, "Lamp"),
    ],
    [
      wire("w1", "in-a:out", "module-1:i0"),
      wire("w2", "in-b:out", "module-1:i1"),
      wire("w3", "module-1:o0", "out:in"),
    ],
  );
}

/** NAND 1 and NAND 2 feed each other; NAND 3 reads the loop and Sensor A. */
function loopWithReader(): Circuit {
  return circuit(
    [
      inputNode("in-a", 0, "Sensor A"),
      nandNode("nand-1"),
      nandNode("nand-2"),
      nandNode("nand-3"),
      outputNode("out", 0, "Lamp"),
    ],
    [
      wire("w1", "in-a:out", "nand-1:a"),
      wire("w2", "nand-2:out", "nand-1:b"),
      wire("w3", "nand-1:out", "nand-2:a"),
      wire("w4", "in-a:out", "nand-2:b"),
      wire("w5", "in-a:out", "nand-3:a"),
      wire("w6", "nand-2:out", "nand-3:b"),
      wire("w7", "nand-3:out", "out:in"),
    ],
  );
}

function outputColumn(draft: Circuit): (0 | 1 | null)[] {
  return truthTable(draft).map((row) => row.outputs[0] ?? null);
}

describe("evaluate", () => {
  it("drives the AND output from both sensors", () => {
    // #when
    const result = evaluate(andCircuit(), [1, 1]);

    // #then
    expect([result.inputs, result.outputs]).toEqual([[1, 1], [1]]);
  });

  it("gives every pin of every node a value for wire highlighting", () => {
    // #given
    const draft = xorCircuit();
    const allPins = draft.nodes.flatMap((node) => {
      const { inputs, outputs } = pinsOf(node);
      return [...inputs, ...outputs].map((pin) =>
        pinKey({ node: node.id, pin }),
      );
    });

    // #when
    const { pins } = evaluate(draft, [1, 0]);

    // #then
    expect(Object.keys(pins).toSorted()).toEqual(allPins.toSorted());
  });

  it("carries each wire's value from its output pin to its input pin", () => {
    // #given
    const draft = xorCircuit();

    // #when
    const { pins } = evaluate(draft, [1, 0]);

    // #then
    expect(
      draft.wires.every((w) => pins[pinKey(w.to)] === pins[pinKey(w.from)]),
    ).toBe(true);
  });

  it("computes the intermediate XOR signals", () => {
    // #when
    const { pins } = evaluate(xorCircuit(), [1, 0]);

    // #then
    expect(
      ["nand-1", "nand-2", "nand-3", "nand-4"].map((id) => pins[`${id}:out`]),
    ).toEqual([1, 0, 1, 1]);
  });

  it.each([
    ["NAND(0, floating) is 1", [0], 1],
    ["NAND(1, floating) is unknown", [1], null],
  ] as const)("knows %s", (_case, inputs, expected) => {
    // #when
    const { outputs } = evaluate(floatingNand(), inputs);

    // #then
    expect(outputs).toEqual([expected]);
  });

  it("leaves NAND(floating, floating) unknown", () => {
    // #given
    const draft = circuit(
      [nandNode("nand-1"), outputNode("out", 0, "Lamp")],
      [wire("w1", "nand-1:out", "out:in")],
    );

    // #when
    const { outputs } = evaluate(draft, []);

    // #then
    expect(outputs).toEqual([null]);
  });

  it("reads an output with no wire as unknown", () => {
    // #given
    const draft = {
      ...andCircuit(),
      wires: andCircuit().wires.filter((w) => w.id !== "w5"),
    };

    // #when
    const { outputs } = evaluate(draft, [1, 1]);

    // #then
    expect(outputs).toEqual([null]);
  });

  it("reads a pin with two wires as unknown", () => {
    // #given
    const base = andCircuit();
    const draft = {
      ...base,
      wires: [...base.wires, wire("w6", "in-b:out", "nand-1:a")],
    };

    // #when
    const { pins } = evaluate(draft, [1, 0]);

    // #then
    expect(pins["nand-1:a"]).toBeNull();
  });

  it("reads missing input bits as 0", () => {
    // #when
    const result = evaluate(andCircuit(), [1]);

    // #then
    expect([result.inputs, result.outputs]).toEqual([[1, 0], [0]]);
  });

  it("sets every pin on a loop to unknown and still finishes", () => {
    // #when
    const { pins } = evaluate(loopWithReader(), [1]);

    // #then
    expect([
      pins["nand-1:out"],
      pins["nand-2:out"],
      pins["nand-1:b"],
      pins["nand-2:a"],
    ]).toEqual([null, null, null, null]);
  });

  it("lets a gate downstream of a loop resolve when its other input decides it", () => {
    // #when
    const { outputs } = evaluate(loopWithReader(), [0]);

    // #then
    expect(outputs).toEqual([1]);
  });

  it("reads a gate wired into itself as unknown", () => {
    // #given
    const draft = circuit(
      [
        inputNode("in-a", 0, "Sensor A"),
        nandNode("nand-1"),
        outputNode("out", 0, "Lamp"),
      ],
      [
        wire("w1", "in-a:out", "nand-1:a"),
        wire("w2", "nand-1:out", "nand-1:b"),
        wire("w3", "nand-1:out", "out:in"),
      ],
    );

    // #when
    const { outputs } = evaluate(draft, [0]);

    // #then
    expect(outputs).toEqual([null]);
  });

  it("evaluates a module from its cached truth table", () => {
    // #when
    const column = outputColumn(wiredModule(xorModule()));

    // #then
    expect(column).toEqual([0, 1, 1, 0]);
  });

  it("resolves a module output when every value of a floating input agrees", () => {
    // #when
    const { outputs } = evaluate(floatingModule(andModule()), [0]);

    // #then
    expect(outputs).toEqual([0]);
  });

  it("leaves a module output unknown when a floating input could change it", () => {
    // #when
    const { outputs } = evaluate(floatingModule(xorModule()), [1]);

    // #then
    expect(outputs).toEqual([null]);
  });

  it.each([
    ["has not been read", xorModule({ truthTable: undefined })],
    ["has a malformed truth table", xorModule({ truthTable: [[0], [1]] })],
  ])("leaves the outputs of a module that %s unknown", (_case, module) => {
    // #when
    const column = outputColumn(wiredModule(module));

    // #then
    expect(column).toEqual([null, null, null, null]);
  });
});

describe("truthTable", () => {
  it("enumerates rows in packed LSB-first order", () => {
    // #when
    const rows = truthTable(andCircuit());

    // #then
    expect(rows.map((row) => row.inputs)).toEqual([
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ]);
  });

  it.each([
    ["AND of two NANDs", andCircuit(), [0, 0, 0, 1]],
    ["four-NAND XOR", xorCircuit(), [0, 1, 1, 0]],
  ])("computes the %s", (_name, draft, expected) => {
    // #when
    const column = outputColumn(draft);

    // #then
    expect(column).toEqual(expected);
  });

  it("refuses a table with more than 2^16 rows", () => {
    // #given
    const draft = circuit(
      Array.from({ length: 17 }, (_, i) =>
        inputNode(`in-${i}`, i, `Sensor ${i}`),
      ),
      [],
    );

    // #when
    const run = (): unknown => truthTable(draft);

    // #then
    expect(run).toThrow(LogicError);
  });
});

describe("checkMission", () => {
  it("passes Mission 1 with NAND(A, B) followed by NAND(n1, n1)", () => {
    // #when
    const check = checkMission(andCircuit(), MISSION_1);

    // #then
    expect([check.passed, check.firstFailingIndex]).toEqual([true, null]);
  });

  it("reports each case with its inputs, outputs and expectation", () => {
    // #when
    const { rows } = checkMission(andCircuit(), MISSION_1);

    // #then
    expect(rows[2]).toEqual({
      index: 2,
      inputs: [0, 1],
      outputs: [0],
      expected: [0],
      pass: true,
    });
  });

  it("accepts a different topology with the same truth table", () => {
    // #given
    const draft = circuit(
      [
        inputNode("in-a", 0, "Sensor A"),
        inputNode("in-b", 1, "Sensor B"),
        moduleNode("module-1", andModule()),
        outputNode("out", 0, "Gate open"),
      ],
      [
        wire("w1", "in-a:out", "module-1:i0"),
        wire("w2", "in-b:out", "module-1:i1"),
        wire("w3", "module-1:o0", "out:in"),
      ],
    );

    // #when
    const check = checkMission(draft, MISSION_1);

    // #then
    expect(check.passed).toBe(true);
  });

  it("points at the first failing case", () => {
    // #given
    const singleNand = circuit(
      [
        inputNode("in-a", 0, "Sensor A"),
        inputNode("in-b", 1, "Sensor B"),
        nandNode("nand-1"),
        outputNode("out", 0, "Gate open"),
      ],
      [
        wire("w1", "in-a:out", "nand-1:a"),
        wire("w2", "in-b:out", "nand-1:b"),
        wire("w3", "nand-1:out", "out:in"),
      ],
    );

    // #when
    const check = checkMission(singleNand, MISSION_1);

    // #then
    expect([check.passed, check.firstFailingIndex]).toEqual([false, 0]);
  });

  it("fails Mission 2 with an AND circuit at the first differing case", () => {
    // #when
    const check = checkMission(andCircuit(), MISSION_2);

    // #then
    expect(check.firstFailingIndex).toBe(1);
  });

  it("fails only the cases where a floating pin leaves the output unknown", () => {
    // #given NAND 2 input b floats, so NAND 2 is decided only when NAND 1 outputs 0 (A=1, B=1)
    const draft = {
      ...andCircuit(),
      wires: andCircuit().wires.filter((w) => w.id !== "w4"),
    };

    // #when
    const check = checkMission(draft, MISSION_1);

    // #then
    expect(check.rows.map((row) => [row.outputs[0], row.pass])).toEqual([
      [null, false],
      [null, false],
      [null, false],
      [1, true],
    ]);
  });

  it("does not pass a draft whose output depends on a floating pin", () => {
    // #given
    const draft = {
      ...andCircuit(),
      wires: andCircuit().wires.filter((w) => w.id !== "w4"),
    };

    // #when
    const check = checkMission(draft, MISSION_1);

    // #then
    expect([check.passed, check.firstFailingIndex]).toEqual([false, 0]);
  });

  it("does not pass a correct table while the draft has an error", () => {
    // #given
    const base = andCircuit();
    const draft = {
      ...base,
      nodes: [...base.nodes, nandNode("nand-3"), nandNode("nand-4")],
      wires: [
        ...base.wires,
        wire("w6", "nand-3:out", "nand-4:a"),
        wire("w7", "nand-4:out", "nand-3:a"),
      ],
    };

    // #when
    const check = checkMission(draft, MISSION_1);

    // #then
    expect([check.passed, check.firstFailingIndex]).toEqual([false, null]);
  });

  it("shows a missing input as a failing case", () => {
    // #given
    const onlyA = circuit(
      [
        inputNode("in-a", 0, "Sensor A"),
        nandNode("nand-1"),
        nandNode("nand-2"),
        outputNode("out", 0, "Gate open"),
      ],
      [
        wire("w1", "in-a:out", "nand-1:a"),
        wire("w2", "in-a:out", "nand-1:b"),
        wire("w3", "nand-1:out", "nand-2:a"),
        wire("w4", "nand-1:out", "nand-2:b"),
        wire("w5", "nand-2:out", "out:in"),
      ],
    );

    // #when
    const check = checkMission(onlyA, MISSION_1);

    // #then
    expect([check.rows.length, check.firstFailingIndex]).toEqual([4, 1]);
  });

  it("shows an extra input as failing cases the mission does not define", () => {
    // #given
    const base = andCircuit();
    const draft = {
      ...base,
      nodes: [...base.nodes, inputNode("in-c", 2, "Sensor C")],
    };

    // #when
    const check = checkMission(draft, MISSION_1);

    // #then
    expect([
      check.rows.length,
      check.firstFailingIndex,
      check.rows[4]?.expected,
    ]).toEqual([8, 4, []]);
  });
});
