import type { Bit } from "@gatequest/tapeout";
import { describe, expect, it } from "vitest";
import {
  andCircuit,
  andModule,
  circuit,
  inputNode,
  moduleNode,
  nandNode,
  outputNode,
  wire,
  xorCircuit,
  xorModule,
} from "./test-circuits";
import type { Circuit, Issue, IssueCode, ModuleBinding } from "./types";
import { canConnect, validate } from "./validate";

const SHORT_TABLE: Bit[][] = [[0], [1], [1]];
const RAGGED_TABLE: Bit[][] = [[0], [1, 0], [1], [0]];

function withoutWire(draft: Circuit, wireId: string): Circuit {
  return { ...draft, wires: draft.wires.filter((w) => w.id !== wireId) };
}

function issuesWithCode(draft: Circuit, code: IssueCode): Issue[] {
  return validate(draft).filter((issue) => issue.code === code);
}

/** XOR module feeding the AND circuit's output, so one binding can be broken at a time. */
function moduleDraft(module: ModuleBinding): Circuit {
  return circuit(
    [
      inputNode("in-a", 0, "Sensor A"),
      inputNode("in-b", 1, "Sensor B"),
      moduleNode("module-1", module),
      outputNode("out", 0, "Diverter"),
    ],
    [
      wire("w1", "in-a:out", "module-1:i0"),
      wire("w2", "in-b:out", "module-1:i1"),
      wire("w3", "module-1:o0", "out:in"),
    ],
  );
}

/** NAND 1 and NAND 2 feed each other; the loop drives the output. */
function loopDraft(): Circuit {
  return circuit(
    [
      inputNode("in-a", 0, "Sensor A"),
      nandNode("nand-1"),
      nandNode("nand-2"),
      outputNode("out", 0, "Gate open"),
    ],
    [
      wire("w1", "in-a:out", "nand-1:a"),
      wire("w2", "nand-2:out", "nand-1:b"),
      wire("w3", "nand-1:out", "nand-2:a"),
      wire("w4", "in-a:out", "nand-2:b"),
      wire("w5", "nand-2:out", "out:in"),
    ],
  );
}

describe("validate", () => {
  it.each([
    ["Mission 1 AND", andCircuit()],
    ["Mission 2 XOR", xorCircuit()],
    ["a single-module parent", moduleDraft(xorModule())],
  ])("finds nothing wrong with %s", (_name, draft) => {
    // #when
    const issues = validate(draft);

    // #then
    expect(issues).toEqual([]);
  });

  it("names the gate and says what to do when a pin inside the output cone is unconnected", () => {
    // #given
    const draft = withoutWire(andCircuit(), "w4");

    // #when
    const issues = issuesWithCode(draft, "UNCONNECTED_INPUT");

    // #then
    expect(issues).toEqual([
      {
        code: "UNCONNECTED_INPUT",
        severity: "error",
        nodeIds: ["nand-2"],
        message:
          "NAND 2 input b is not connected. Wire an input or another gate's output into it.",
      },
    ]);
  });

  it("only warns about unconnected pins on a gate that feeds no output", () => {
    // #given
    const draft = {
      ...andCircuit(),
      nodes: [...andCircuit().nodes, nandNode("nand-3")],
    };

    // #when
    const issues = validate(draft).map(({ code, severity, nodeIds }) => ({
      code,
      severity,
      nodeIds,
    }));

    // #then
    expect(issues).toEqual([
      { code: "UNCONNECTED_INPUT", severity: "warning", nodeIds: ["nand-3"] },
      { code: "UNCONNECTED_INPUT", severity: "warning", nodeIds: ["nand-3"] },
      { code: "UNUSED_GATE", severity: "warning", nodeIds: ["nand-3"] },
    ]);
  });

  it("warns that a fully wired gate feeding no output will be left out", () => {
    // #given
    const base = andCircuit();
    const draft = {
      ...base,
      nodes: [...base.nodes, nandNode("nand-3")],
      wires: [
        ...base.wires,
        wire("w6", "in-a:out", "nand-3:a"),
        wire("w7", "in-b:out", "nand-3:b"),
      ],
    };

    // #when
    const issues = validate(draft);

    // #then
    expect(issues).toEqual([
      {
        code: "UNUSED_GATE",
        severity: "warning",
        nodeIds: ["nand-3"],
        message:
          "NAND 3 doesn't feed any output, so it will be left out when you publish. Wire it toward an output or delete it.",
      },
    ]);
  });

  it("reports an output with no wire", () => {
    // #given
    const draft = withoutWire(andCircuit(), "w5");

    // #when
    const issues = issuesWithCode(draft, "UNDRIVEN_OUTPUT");

    // #then
    expect(issues).toEqual([
      {
        code: "UNDRIVEN_OUTPUT",
        severity: "error",
        nodeIds: ["out"],
        message:
          "Gate open isn't connected to anything. Wire a gate's output into it.",
      },
    ]);
  });

  it("reports a node id used twice", () => {
    // #given
    const base = andCircuit();
    const draft = { ...base, nodes: [...base.nodes, nandNode("nand-1")] };

    // #when
    const issues = issuesWithCode(draft, "DUPLICATE_ID");

    // #then
    expect(issues).toMatchObject([{ severity: "error", nodeIds: ["nand-1"] }]);
  });

  it("reports a wire id used twice", () => {
    // #given
    const base = andCircuit();
    const draft = {
      ...base,
      wires: base.wires.map((w) => (w.id === "w4" ? { ...w, id: "w3" } : w)),
    };

    // #when
    const issues = issuesWithCode(draft, "DUPLICATE_ID");

    // #then
    expect(issues).toMatchObject([{ severity: "error", wireIds: ["w3"] }]);
  });

  it("reports a wire attached to a part that is gone", () => {
    // #given
    const base = andCircuit();
    const draft = {
      ...base,
      wires: [...base.wires, wire("w6", "ghost:out", "nand-2:a")],
    };

    // #when
    const issues = issuesWithCode(draft, "UNKNOWN_NODE");

    // #then
    expect(issues).toEqual([
      {
        code: "UNKNOWN_NODE",
        severity: "error",
        wireIds: ["w6"],
        message:
          'A wire is attached to "ghost", which is no longer on the board. Delete that wire.',
      },
    ]);
  });

  it("reports a wire attached to a pin the gate does not have", () => {
    // #given
    const base = andCircuit();
    const draft = {
      ...base,
      wires: [...base.wires, wire("w6", "in-a:out", "nand-2:c")],
    };

    // #when
    const issues = issuesWithCode(draft, "UNKNOWN_PIN");

    // #then
    expect(issues).toEqual([
      {
        code: "UNKNOWN_PIN",
        severity: "error",
        nodeIds: ["nand-2"],
        wireIds: ["w6"],
        message: 'NAND 2 has no pin "c". Delete that wire.',
      },
    ]);
  });

  it("reports a wire that runs from an input pin", () => {
    // #given
    const base = andCircuit();
    const draft = {
      ...base,
      wires: [...base.wires, wire("w6", "nand-1:a", "nand-2:a")],
    };

    // #when
    const issues = issuesWithCode(draft, "DIRECTION");

    // #then
    expect(issues).toMatchObject([
      { severity: "error", nodeIds: ["nand-1", "nand-2"], wireIds: ["w6"] },
    ]);
  });

  it("reports an input pin with two wires", () => {
    // #given
    const base = andCircuit();
    const draft = {
      ...base,
      wires: [...base.wires, wire("w6", "in-b:out", "nand-1:a")],
    };

    // #when
    const issues = issuesWithCode(draft, "PIN_ALREADY_DRIVEN");

    // #then
    expect(issues).toEqual([
      {
        code: "PIN_ALREADY_DRIVEN",
        severity: "error",
        nodeIds: ["nand-1"],
        wireIds: ["w1", "w6"],
        message:
          "NAND 1 input a has 2 wires coming in. Keep one and remove the others.",
      },
    ]);
  });

  it("reports a gate wired into itself", () => {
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
    const issues = validate(draft).map(({ code }) => code);

    // #then
    expect(issues).toEqual(["SELF_LOOP"]);
  });

  it("reports a loop through several gates with the wires that form it", () => {
    // #when
    const issues = issuesWithCode(loopDraft(), "CYCLE");

    // #then
    expect(issues).toEqual([
      {
        code: "CYCLE",
        severity: "error",
        nodeIds: ["nand-1", "nand-2"],
        wireIds: ["w2", "w3"],
        message:
          "NAND 1 and NAND 2 feed each other in a loop, so the signal never settles. Remove one of the wires between them.",
      },
    ]);
  });

  it.each([
    ["two inputs share a number", [0, 0], ["in-a", "in-b"]],
    ["the numbers skip one", [0, 2], ["in-b"]],
    ["a number is negative", [-1, 1], ["in-a"]],
  ])("reports input numbering when %s", (_case, indices, offenders) => {
    // #given
    const draft = circuit(
      [
        inputNode("in-a", indices[0] ?? 0, "Sensor A"),
        inputNode("in-b", indices[1] ?? 0, "Sensor B"),
      ],
      [],
    );

    // #when
    const issues = issuesWithCode(draft, "INPUT_INDEX");

    // #then
    expect(issues).toMatchObject([{ severity: "error", nodeIds: offenders }]);
  });

  it("explains output numbering in words", () => {
    // #given
    const base = andCircuit();
    const renumbered = {
      ...base,
      nodes: base.nodes.map((node) =>
        node.id === "out" ? outputNode("out", 1, "Gate open") : node,
      ),
    };

    // #when
    const issues = issuesWithCode(renumbered, "OUTPUT_INDEX");

    // #then
    expect(issues.map((issue) => issue.message)).toEqual([
      "The only output must be number 0. Renumber Gate open.",
    ]);
  });

  it.each([
    [
      "a chain other than X Layer",
      { chainId: 56 },
      "XOR is bound to chain 56, and only X Layer (196) modules can be used. Reload the module from X Layer.",
    ],
    [
      "a malformed processor address",
      { cpu: "0x1234" as const },
      "XOR points to an invalid processor address (0x1234). Reload the module from X Layer.",
    ],
    [
      "circuit id 0",
      { circuitId: "0" },
      'XOR has an invalid circuit id ("0"). Reload the module from X Layer.',
    ],
    [
      "a circuit id above 2^64 - 1",
      { circuitId: "18446744073709551616" },
      'XOR has an invalid circuit id ("18446744073709551616"). Reload the module from X Layer.',
    ],
    [
      "no outputs",
      { nOut: 0, outputNames: [] },
      "XOR has an invalid output count (0). Reload the module from X Layer.",
    ],
    [
      "too many input names",
      { inputNames: ["A", "B", "C"] },
      "XOR has 3 input names for 2 inputs. Reload the module from X Layer.",
    ],
    [
      "a short truth table",
      { truthTable: SHORT_TABLE },
      "XOR has a truth table with 3 rows, but 2 inputs need 4. Reload the module from X Layer.",
    ],
    [
      "a truth table row of the wrong width",
      { truthTable: RAGGED_TABLE },
      "XOR has a truth table whose row 1 is not 1 bits. Reload the module from X Layer.",
    ],
  ])("reports a module binding with %s", (_case, overrides, message) => {
    // #given
    const draft = moduleDraft(xorModule(overrides));

    // #when
    const issues = issuesWithCode(draft, "MODULE_PIN_MISMATCH");

    // #then
    expect(issues).toEqual([
      {
        code: "MODULE_PIN_MISMATCH",
        severity: "error",
        nodeIds: ["module-1"],
        message,
      },
    ]);
  });

  it("warns, without blocking, about a module whose truth table has not been read", () => {
    // #given
    const draft = moduleDraft(xorModule({ truthTable: undefined }));

    // #when
    const issues = validate(draft);

    // #then
    expect(issues).toEqual([
      {
        code: "MODULE_UNREAD",
        severity: "warning",
        nodeIds: ["module-1"],
        message:
          "XOR hasn't been read from X Layer yet, so its outputs show as unknown. Load the module to preview it.",
      },
    ]);
  });

  it("reports a draft with more than 256 parts", () => {
    // #given
    const draft = circuit(
      Array.from({ length: 257 }, (_, i) => nandNode(`nand-${i + 1}`)),
      [],
    );

    // #when
    const issues = issuesWithCode(draft, "TOO_LARGE");

    // #then
    expect(issues.map((issue) => issue.message)).toEqual([
      "This circuit has 257 parts, more than the 256 allowed. Remove some gates.",
    ]);
  });

  it.each([
    ["inputs", (i: number) => inputNode(`in-${i}`, i, `Sensor ${i}`)],
    ["outputs", (i: number) => outputNode(`out-${i}`, i, `Lamp ${i}`)],
  ])("reports more than 8 %s", (noun, make) => {
    // #given
    const draft = circuit(
      Array.from({ length: 9 }, (_, i) => make(i)),
      [],
    );

    // #when
    const issues = issuesWithCode(draft, "TOO_LARGE");

    // #then
    expect(issues.map((issue) => issue.message)).toEqual([
      `This circuit has 9 ${noun}, more than the 8 allowed. Remove ${noun === "inputs" ? "an input" : "an output"}.`,
    ]);
  });

  it("reports a module with more than 8 inputs", () => {
    // #given
    const wide = andModule({
      nIn: 9,
      inputNames: Array.from({ length: 9 }, (_, i) => `I${i}`),
      truthTable: undefined,
    });

    // #when
    const issues = issuesWithCode(
      circuit([moduleNode("module-1", wide)], []),
      "TOO_LARGE",
    );

    // #then
    expect(issues).toMatchObject([
      { severity: "error", nodeIds: ["module-1"] },
    ]);
  });
});

describe("canConnect", () => {
  /** AND circuit before NAND 2 is wired in. */
  function partialAnd(): Circuit {
    return withoutWire(
      withoutWire(withoutWire(andCircuit(), "w3"), "w4"),
      "w5",
    );
  }

  it("allows an output pin to feed a free input pin", () => {
    // #when
    const check = canConnect(
      partialAnd(),
      { node: "nand-1", pin: "out" },
      { node: "nand-2", pin: "a" },
    );

    // #then
    expect(check).toEqual({ ok: true });
  });

  it("allows one output to fan out to several inputs", () => {
    // #given
    const draft = withoutWire(andCircuit(), "w4");

    // #when
    const check = canConnect(
      draft,
      { node: "nand-1", pin: "out" },
      { node: "nand-2", pin: "b" },
    );

    // #then
    expect(check).toEqual({ ok: true });
  });

  it.each([
    [
      "a missing part",
      { node: "ghost", pin: "out" },
      { node: "nand-2", pin: "a" },
      'There is no part "ghost" on the board.',
    ],
    [
      "a missing pin",
      { node: "nand-1", pin: "out" },
      { node: "nand-2", pin: "c" },
      'NAND 2 has no pin "c".',
    ],
    [
      "input to input",
      { node: "nand-1", pin: "a" },
      { node: "nand-2", pin: "a" },
      "Wires run from an output pin to an input pin.",
    ],
    [
      "output to output",
      { node: "nand-1", pin: "out" },
      { node: "in-a", pin: "out" },
      "Wires run from an output pin to an input pin.",
    ],
    [
      "a gate into itself",
      { node: "nand-2", pin: "out" },
      { node: "nand-2", pin: "a" },
      "NAND 2 can't feed its own input. Wire it to a different gate.",
    ],
    [
      "a pin that already has a wire",
      { node: "in-b", pin: "out" },
      { node: "nand-1", pin: "a" },
      "This pin already has an input. Remove that wire first.",
    ],
  ])("refuses %s", (_case, from, to, reason) => {
    // #when
    const check = canConnect(partialAnd(), from, to);

    // #then
    expect(check).toEqual({ ok: false, reason });
  });

  it("treats a pin whose only wire comes from a deleted part as free, as validate() does", () => {
    // #given NAND 2 input a fed only by a wire from a part that is no longer on the board
    const base = withoutWire(andCircuit(), "w3");
    const draft = {
      ...base,
      wires: [...base.wires, wire("w3", "ghost:out", "nand-2:a")],
    };

    // #when
    const check = canConnect(
      draft,
      { node: "nand-1", pin: "out" },
      { node: "nand-2", pin: "a" },
    );

    // #then validate() calls that pin unconnected, so connecting it is allowed
    expect(check).toEqual({ ok: true });
  });

  it("refuses a wire that would close a loop", () => {
    // #given
    const draft = withoutWire(andCircuit(), "w2");

    // #when
    const check = canConnect(
      draft,
      { node: "nand-2", pin: "out" },
      { node: "nand-1", pin: "b" },
    );

    // #then
    expect(check).toEqual({
      ok: false,
      reason: "That wire would loop the signal back into itself.",
    });
  });
});
