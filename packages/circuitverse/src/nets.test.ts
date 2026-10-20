import { truthTable } from "@gatequest/logic";
import { describe, expect, it } from "vitest";
import { importScope } from "./import";
import type { JsonObject } from "./json";
import { buildNets, netSources, survivingNodes } from "./nets";
import type { ImportResult } from "./report";
import { nodeAt, projectOf, testProject, testScope } from "./test-projects";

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

describe("buildNets", () => {
  it("joins wire nodes and claimed pins and drops pins nobody claims", () => {
    // #given pin 0 and pin 2 joined through wire node 1, an unclaimed pin 3, and a lone claimed pin 4
    const types = [1, 2, 0, 0, 0];
    const connections = [[1], [0, 2, 3], [1], [1], []];
    // #when nets are built
    const nets = buildNets(types, connections, new Set([0, 2, 4]));
    // #then two nets remain and the stray pin is dropped
    expect({
      count: nets.count,
      dropped: nets.dropped,
      joined: nets.find(0) === nets.find(2),
    }).toEqual({ count: 2, dropped: [3], joined: true });
  });
});

describe("survivingNodes, CircuitVerse's removeBugNodes", () => {
  it("keeps the node that slides to the front when the first node is deleted", () => {
    // #given two unclaimed pins at indexes 0 and 1, then a claimed pin
    const types = [0, 1, 1];
    const connections = [[], [2], [1]];
    // #when the loader's cleanup is replayed
    const alive = survivingNodes(types, connections, new Set([2]));
    // #then node 0 is deleted and node 1, never looked at again, survives
    expect(alive).toEqual([false, true, true]);
  });

  it("deletes every later unclaimed pin while the first node stays claimed", () => {
    // #given a claimed pin first, then two unclaimed pins
    const alive = survivingNodes([1, 0, 0], [[], [], []], new Set([0]));
    // #then both strays go
    expect(alive).toEqual([true, false, false]);
  });

  it("follows a cascade that deletes the first wire node", () => {
    // #given wire node 0 hanging only off unclaimed pin 1, then unclaimed pin 2 and a claimed pin
    const types = [2, 0, 0, 1];
    const connections = [[1], [0], [], []];
    // #when the cleanup is replayed
    const alive = survivingNodes(types, connections, new Set([3]));
    // #then deleting pin 1 takes wire node 0 with it, and pin 2 reaches the front and stays
    expect(alive).toEqual([false, false, true, true]);
  });
});

describe("netSources", () => {
  it("tells a driven pin from a floating one and from contention", () => {
    // #given nodes 0-1 joined, node 2 alone, node 3-4 joined with two drivers
    const nets = buildNets(
      [1, 0, 0, 1, 1],
      [[1], [0], [], [4], [3]],
      new Set([0, 1, 2, 3, 4]),
    );
    const sourceOf = netSources(nets, [
      { sid: "Input[0]", node: 0 },
      { sid: "Input[1]", node: 3 },
      { sid: "AndGate[0]", node: 4 },
    ]);
    // #when each sink is resolved
    const sources = [1, 2, 3].map(sourceOf);
    // #then each kind is reported
    expect(sources).toEqual([
      { kind: "driven", driver: "Input[0]" },
      { kind: "floating" },
      { kind: "contention", drivers: ["Input[1]", "AndGate[0]"] },
    ]);
  });
});

describe("wiring checks in importScope", () => {
  it("names a floating gate input by element and pin", () => {
    // #given an AND gate whose second input is wired to nothing
    const scope = testScope();
    const a = scope.input("A");
    scope.output("Y", scope.gate("AndGate", [a, null], { label: "AND" }));
    // #when the scope is imported
    const result = importOnly(scope.build());
    // #then the floating pin is reported
    expect(errors(result)).toEqual([
      'FLOATING_INPUT: "AND" (AndGate[0]) input 2 isn\'t driven by anything (a floating input), so CircuitVerse leaves its value undefined. Wire it in CircuitVerse and export again.',
    ]);
  });

  it("reports two drivers on one wire once, naming both", () => {
    // #given inputs A and B shorted together and feeding both AND inputs
    const scope = testScope();
    const a = scope.input("A");
    const b = scope.input("B");
    scope.connect(a, b);
    scope.output("Y", scope.gate("AndGate", [a, a], { label: "AND" }));
    // #when the scope is imported
    const result = importOnly(scope.build());
    // #then one contention issue names both drivers
    expect(errors(result)).toEqual([
      'CONTENTION: "A" (Input[0]) and "B" (Input[1]) drive the same wire into "AND" (AndGate[0]) input 1. CircuitVerse reports this as contention. Keep one driver per wire and export again.',
    ]);
  });

  it("refuses a multi-bit Input", () => {
    // #given an 8-bit input
    const scope = testScope();
    const bus = scope.input("BUS", { bitWidth: 8 });
    scope.output("Y", scope.gate("NotGate", [bus], { label: "NOT" }));
    // #when the scope is imported
    const result = importOnly(scope.build());
    // #then the bus is refused
    expect(errors(result)).toEqual([
      'MULTI_BIT: "BUS" (Input[0]) is 8 bits wide. GateQuest imports 1-bit signals only, not buses.',
    ]);
  });

  it("refuses a 1-bit gate whose pin node carries several bits", () => {
    // #given a NOT gate whose input node says 4 bits
    const scope = testScope();
    const a = scope.input("A");
    const not = scope.gate("NotGate", [a], { label: "NOT" });
    scope.output("Y", not);
    const built = scope.build();
    nodeAt(built, scope.inputPins(not)[0] ?? -1).bitWidth = 4;
    // #when the scope is imported
    const result = importOnly(built);
    // #then the pin is refused
    expect(errors(result)).toEqual([
      'MULTI_BIT: "NOT" (NotGate[0]) input carries 4 bits. GateQuest imports 1-bit signals only, not buses.',
    ]);
  });

  it("refuses a pin saved on a node of the wrong type", () => {
    // #given an Input whose driving node is saved as type 0
    const scope = testScope();
    const a = scope.input("A");
    scope.output("Y", scope.gate("NotGate", [a], { label: "NOT" }));
    const built = scope.build();
    nodeAt(built, a).type = 0;
    // #when the scope is imported
    const result = importOnly(built);
    // #then the mismatch is named
    expect(errors(result)).toEqual([
      'PIN_TYPE_MISMATCH: "A" (Input[0]) output uses node 0 of type 0, but this pin needs a type 1 node.',
    ]);
  });

  it("follows a net through a wire bend and through another gate's input pin", () => {
    // #given A reaching the AND through a junction, and the OR's first input wired to the AND's input pin
    const scope = testScope();
    const a = scope.input("A");
    const b = scope.input("B");
    const and = scope.gate("AndGate", [scope.junction(a), b], { label: "AND" });
    const or = scope.gate("OrGate", [null, b], { label: "OR" });
    scope.connect(scope.inputPins(and)[0] ?? -1, scope.inputPins(or)[0] ?? -1);
    scope.output("X", and);
    scope.output("Y", or);
    // #when both outputs are imported
    const result = importOnly(scope.build());
    // #then the OR reads A through the AND's pin
    expect(
      result.ok
        ? truthTable(result.circuit).map((row) => row.outputs)
        : errors(result),
    ).toEqual([
      [0, 0],
      [0, 1],
      [0, 1],
      [1, 1],
    ]);
  });

  it("drops pin nodes no element owns, with a notice", () => {
    // #given a stray type-0 node hanging off input A's wire
    const scope = testScope();
    const a = scope.input("A");
    scope.strayPin(a);
    scope.output("Y", scope.gate("NotGate", [a], { label: "NOT" }));
    // #when the scope is imported
    const result = importOnly(scope.build());
    // #then the import goes ahead and says what it dropped
    expect(
      result.report.issues
        .filter((issue) => issue.code === "DROPPED_NODES")
        .map((issue) => `${result.ok} ${issue.message}`),
    ).toEqual([
      "true Dropped 1 pin node that no element owns, as CircuitVerse does when it loads the file.",
    ]);
  });

  it("keeps a stray pin the loader skips, so it shorts the inputs it touches", () => {
    // #given unclaimed pins at indexes 0 and 1, the second joined to both A and B, and Y = AND(A, B)
    const scope = testScope();
    scope.strayPin();
    const stray = scope.strayPin();
    const a = scope.input("A");
    const b = scope.input("B");
    scope.connect(stray, a);
    scope.connect(stray, b);
    scope.output("Y", scope.gate("AndGate", [a, b], { label: "AND" }));
    // #when the scope is imported
    const result = importOnly(scope.build());
    // #then A and B drive one wire, as they do in CircuitVerse
    expect(errors(result)).toEqual([
      'CONTENTION: "A" (Input[0]) and "B" (Input[1]) drive the same wire into "AND" (AndGate[0]) input 1. CircuitVerse reports this as contention. Keep one driver per wire and export again.',
    ]);
  });

  it("follows a kept stray pin from an input to an output", () => {
    // #given unclaimed pins at indexes 0 and 1, the second joining A to Y's unwired pin
    const scope = testScope();
    scope.strayPin();
    const stray = scope.strayPin();
    const a = scope.input("A");
    const yPin = scope.nodeCount();
    scope.output("Y", null);
    scope.connect(stray, a);
    scope.connect(stray, yPin);
    // #when the scope is imported
    const result = importOnly(scope.build());
    // #then Y follows A, and the report says which node it kept and which it dropped
    expect({
      table: result.ok
        ? truthTable(result.circuit).map((row) => row.outputs)
        : errors(result),
      notices: result.report.issues
        .filter((issue) => issue.severity === "notice")
        .map((issue) => issue.code),
    }).toEqual({
      table: [[0], [1]],
      notices: ["DROPPED_NODES", "STRAY_NODE_KEPT"],
    });
  });

  it("counts the nets of the scope's wiring", () => {
    // #given A and B into an AND into Y: three nets
    const scope = testScope();
    const a = scope.input("A");
    const b = scope.input("B");
    scope.output("Y", scope.gate("AndGate", [a, b], { label: "AND" }));
    // #when the scope is imported
    const result = importOnly(scope.build());
    // #then the report counts them
    expect(result.report.nets).toBe(3);
  });
});
