import { describe, expect, it } from "vitest";
import {
  describePin,
  nextNodeId,
  nodeLabel,
  pinDirection,
  pinKey,
  pinsOf,
} from "./pins";
import {
  andCircuit,
  circuit,
  inputNode,
  moduleNode,
  nandNode,
  outputNode,
  wire,
  xorModule,
} from "./test-circuits";

describe("pinKey", () => {
  it("joins node and pin with a colon", () => {
    // #given
    const ref = { node: "nand-2", pin: "b" };

    // #when
    const key = pinKey(ref);

    // #then
    expect(key).toBe("nand-2:b");
  });
});

describe("pinsOf", () => {
  it.each([
    [
      "INPUT",
      inputNode("in-a", 0, "Sensor A"),
      { inputs: [], outputs: ["out"] },
    ],
    [
      "OUTPUT",
      outputNode("out", 0, "Gate open"),
      { inputs: ["in"], outputs: [] },
    ],
    ["NAND", nandNode("nand-1"), { inputs: ["a", "b"], outputs: ["out"] }],
  ])("names the pins of a %s node", (_kind, node, expected) => {
    // #when
    const pins = pinsOf(node);

    // #then
    expect(pins).toEqual(expected);
  });

  it("numbers module pins from nIn and nOut", () => {
    // #given
    const node = moduleNode(
      "module-1",
      xorModule({
        nIn: 3,
        nOut: 2,
        inputNames: ["A", "B", "C"],
        outputNames: ["S", "C"],
      }),
    );

    // #when
    const pins = pinsOf(node);

    // #then
    expect(pins).toEqual({ inputs: ["i0", "i1", "i2"], outputs: ["o0", "o1"] });
  });

  it.each([
    ["256 inputs", { nIn: 256 }, "inputs"],
    ["a negative input count", { nIn: -1 }, "inputs"],
    ["a fractional output count", { nOut: 1.5 }, "outputs"],
  ] as const)("gives no pins on the broken side of a module with %s", (_case, overrides, side) => {
    // #given
    const node = moduleNode("module-1", xorModule(overrides));

    // #when
    const pins = pinsOf(node);

    // #then
    expect(pins[side]).toEqual([]);
  });
});

describe("pinDirection", () => {
  it.each([
    ["NAND", nandNode("nand-1"), "a", "in"],
    ["NAND", nandNode("nand-1"), "out", "out"],
    ["NAND", nandNode("nand-1"), "c", undefined],
    ["MODULE", moduleNode("module-1", xorModule()), "o0", "out"],
    ["MODULE", moduleNode("module-1", xorModule()), "i2", undefined],
  ])("reports %s pin %s as %s", (_kind, node, pin, expected) => {
    // #when
    const direction = pinDirection(node, pin);

    // #then
    expect(direction).toBe(expected);
  });
});

describe("nextNodeId", () => {
  it.each([
    ["NAND", "nand-3"],
    ["MODULE", "module-1"],
    ["INPUT", "input-1"],
  ] as const)("picks the smallest unused %s id", (kind, expected) => {
    // #given
    const draft = andCircuit();

    // #when
    const id = nextNodeId(draft, kind);

    // #then
    expect(id).toBe(expected);
  });

  it("fills the gap left by a deleted gate", () => {
    // #given
    const draft = circuit([nandNode("nand-1"), nandNode("nand-3")], []);

    // #when
    const id = nextNodeId(draft, "NAND");

    // #then
    expect(id).toBe("nand-2");
  });

  it("skips an id that a wire left from a deleted gate still names", () => {
    // #given NAND 2 input a fed by a wire from a NAND 3 that is no longer on the board
    const base = andCircuit();
    const draft = {
      ...base,
      wires: base.wires.map((w) =>
        w.id === "w3" ? wire("w3", "nand-3:out", "nand-2:a") : w,
      ),
    };

    // #when
    const id = nextNodeId(draft, "NAND");

    // #then a new NAND 3 would bring that wire back to life
    expect(id).toBe("nand-4");
  });
});

describe("nodeLabel", () => {
  const unlabelled = { ...inputNode("in-a", 1, "Sensor A"), label: "" };

  it.each([
    ["a numbered NAND", nandNode("nand-2"), "NAND 2"],
    ["an imported NAND", nandNode("imported-7"), "NAND imported-7"],
    ["a sensor", inputNode("in-a", 0, "Sensor A"), "Sensor A"],
    ["a module", moduleNode("module-1", xorModule()), "XOR"],
    [
      "an unlabelled module",
      moduleNode("module-1", xorModule({ label: " " })),
      "Module #1",
    ],
    ["an unlabelled input", unlabelled, "sensor-a"],
    ["a nameless input", { ...unlabelled, name: "" }, "Input 1"],
  ])("labels %s", (_case, node, expected) => {
    // #when
    const label = nodeLabel(node);

    // #then
    expect(label).toBe(expected);
  });
});

describe("describePin", () => {
  it.each([
    [nandNode("nand-2"), "b", "NAND 2 input b"],
    [nandNode("nand-2"), "out", "NAND 2 output"],
    [moduleNode("module-1", xorModule()), "i1", "XOR input B"],
    [moduleNode("module-1", xorModule()), "o0", "XOR output Y"],
    [outputNode("out", 0, "Gate open"), "in", "Gate open"],
  ])("names pin %#", (node, pin, expected) => {
    // #when
    const description = describePin(node, pin);

    // #then
    expect(description).toBe(expected);
  });
});
