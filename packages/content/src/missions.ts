import type {
  Circuit,
  CircuitNode,
  PinRef,
  Point,
  Wire,
} from "@gatequest/logic";
import { deepFreeze } from "./freeze";
import { MACHINES } from "./machines";
import { getModule, toModuleBinding } from "./modules";
import type { MachineDefinition, Mission, MissionId } from "./types";

/** The editor's grid pitch. Boards are laid out in grid units so every position lands on it. */
const GRID = 12;
const ROW_PITCH = 8;

/**
 * The grid column of each machine's output terminal. Each board is only as wide as its
 * worked solution needs, with two grid squares between parts, so that the first view of
 * every mission, and the solution, fit the workshop's board at 1280px wide without shrinking
 * labels below legible (apps/web/lib/mission-boards.test.ts checks this).
 */
const OUTPUT_COLUMN: Readonly<Record<MissionId, number>> = {
  "loading-gate": 32,
  diverter: 37,
  press: 40,
};

/** The published AND module the press reuses. */
const PRESS_AND = "and-gatesmith-1";

function at(column: number, row: number): Point {
  return { x: column * GRID, y: row * GRID };
}

/** The machine's input terminals down the left edge and its outputs on the right, centred. */
function starterBoard(id: MissionId, machine: MachineDefinition): Circuit {
  const outputColumn = OUTPUT_COLUMN[id];
  const inputCount = machine.inputs.length;
  const outputCount = machine.outputs.length;
  const inputs = machine.inputs.map(
    (input, index): CircuitNode => ({
      id: `in-${index}`,
      kind: "INPUT",
      name: input.name,
      label: input.label,
      index,
      position: at(0, index * ROW_PITCH),
    }),
  );
  const outputs = machine.outputs.map(
    (output, index): CircuitNode => ({
      id: `out-${index}`,
      kind: "OUTPUT",
      name: output.name,
      label: output.label,
      index,
      position: at(
        outputColumn,
        ((inputCount - outputCount) * ROW_PITCH) / 2 + index * ROW_PITCH,
      ),
    }),
  );
  return {
    schemaVersion: 1,
    id: `${id}-starter`,
    name: machine.title,
    nodes: [...inputs, ...outputs],
    wires: [],
  };
}

function solutionBoard(
  id: MissionId,
  starter: Circuit,
  parts: CircuitNode[],
  wires: Wire[],
): Circuit {
  return {
    schemaVersion: 1,
    id: `${id}-solution`,
    name: `${starter.name} solution`,
    nodes: [...starter.nodes, ...parts],
    wires,
  };
}

function nand(id: string, column: number, row: number): CircuitNode {
  return { id, kind: "NAND", position: at(column, row) };
}

function curatedModule(
  id: string,
  key: string,
  column: number,
  row: number,
): CircuitNode {
  return {
    id,
    kind: "MODULE",
    module: toModuleBinding(getModule(key)),
    position: at(column, row),
  };
}

/** Wires from "node:pin" pairs, numbered like the editor numbers them. */
function wired(...pairs: [from: string, to: string][]): Wire[] {
  return pairs.map(([from, to], i) => ({
    id: `wire-${i + 1}`,
    from: pinRef(from),
    to: pinRef(to),
  }));
}

function pinRef(spec: string): PinRef {
  const split = spec.lastIndexOf(":");
  return { node: spec.slice(0, split), pin: spec.slice(split + 1) };
}

function loadingGate(): Mission {
  const machine = MACHINES["loading-gate"];
  const starter = starterBoard("loading-gate", machine);
  return {
    id: "loading-gate",
    order: 1,
    title: "Loading gate",
    summary: "Open the gate only when both sensors read 1.",
    brief:
      "Two sensors watch the loading bay. The gate may lift only when Sensor A and Sensor B both read 1. Your parts tray holds nothing but NAND gates, so build the rule from them and flip the sensors to test all four cases.",
    machine: machine.id,
    concepts: ["NAND gate", "Inverting a signal", "AND"],
    expected: [[0], [0], [0], [1]],
    palette: { nand: true, moduleKeys: [] },
    starter,
    lockedNodeIds: starter.nodes.map((node) => node.id),
    hints: [
      "Try all four sensor combinations. The gate should open only when both sensors read 1.",
      "A NAND gate outputs 0 only when both of its inputs are 1. That is the opposite of what the gate needs.",
      "Send one NAND's output into both inputs of a second NAND. What does that do to the signal?",
      "NAND(A, B) feeding both inputs of another NAND gives A AND B.",
    ],
    solution: solutionBoard(
      "loading-gate",
      starter,
      [nand("nand-1", 14, 4), nand("nand-2", 23, 4)],
      wired(
        ["in-0:out", "nand-1:a"],
        ["in-1:out", "nand-1:b"],
        ["nand-1:out", "nand-2:a"],
        ["nand-1:out", "nand-2:b"],
        ["nand-2:out", "out-0:in"],
      ),
    ),
    reference: { moduleKey: "and-gatesmith-1" },
    composition: null,
  };
}

function diverter(): Mission {
  const machine = MACHINES.diverter;
  const starter = starterBoard("diverter", machine);
  return {
    id: "diverter",
    order: 2,
    title: "Diverter",
    summary: "Send a parcel right when exactly one sensor reads 1.",
    brief:
      "Sensor A and Sensor B sit on either side of the belt. The diverter should send a parcel into the right lane when exactly one sensor reads 1, and let it go straight when both or neither do. That rule is called XOR. Build it from NAND gates and test every case.",
    machine: machine.id,
    concepts: ["XOR", "Reusing a signal", "Building from NAND"],
    expected: [[0], [1], [1], [0]],
    palette: { nand: true, moduleKeys: [] },
    starter,
    lockedNodeIds: starter.nodes.map((node) => node.id),
    hints: [
      "Try all four sensor combinations. The parcel should go right only when the two sensors disagree.",
      "Start with one NAND of A and B. Its output is 0 only when both sensors read 1, and one output can feed several gates.",
      "Give A and that first NAND to a second NAND, and B and the first NAND to a third. Each of them outputs 0 in just one of the cases where the sensors disagree.",
      "With n1 = NAND(A, B), feeding NAND(A, n1) and NAND(B, n1) into a fourth NAND gives A XOR B.",
    ],
    solution: solutionBoard(
      "diverter",
      starter,
      [
        nand("nand-1", 13, 4),
        nand("nand-2", 21, 0),
        nand("nand-3", 21, 8),
        nand("nand-4", 29, 4),
      ],
      wired(
        ["in-0:out", "nand-1:a"],
        ["in-1:out", "nand-1:b"],
        ["in-0:out", "nand-2:a"],
        ["nand-1:out", "nand-2:b"],
        ["in-1:out", "nand-3:a"],
        ["nand-1:out", "nand-3:b"],
        ["nand-2:out", "nand-4:a"],
        ["nand-3:out", "nand-4:b"],
        ["nand-4:out", "out-0:in"],
      ),
    ),
    reference: { moduleKey: "xor-tapeout-1" },
    composition: null,
  };
}

function press(): Mission {
  const machine = MACHINES.press;
  const starter = starterBoard("press", machine);
  return {
    id: "press",
    order: 3,
    title: "Stamping press",
    summary: "Stamp only when the guard is closed and both buttons are held.",
    brief:
      "The press must never stamp while a hand could be under it. It may fire only when the guard is closed and both buttons are held. This time the parts tray has no NAND gates, just an AND module someone already published on X Layer. Use it twice. Your circuit becomes a parent that reuses their work through REF.",
    machine: machine.id,
    concepts: [
      "Reusing a published module",
      "REF composition",
      "Three-input AND",
    ],
    expected: [[0], [0], [0], [0], [0], [0], [0], [1]],
    palette: { nand: false, moduleKeys: [PRESS_AND] },
    starter,
    lockedNodeIds: starter.nodes.map((node) => node.id),
    hints: [
      "Try all eight combinations. The press should stamp in only one of them, when all three inputs read 1.",
      "An AND module takes two inputs, but its output is an ordinary signal. You can wire it into another part.",
      "Combine Guard closed and Left button with one AND module first. What still has to be combined with Right button?",
      "AND(Guard closed, Left button) feeding a second AND module, with Right button on its other input, gives a 1 only when all three inputs are 1.",
    ],
    solution: solutionBoard(
      "press",
      starter,
      [
        curatedModule("module-1", PRESS_AND, 16, 2),
        curatedModule("module-2", PRESS_AND, 28, 7),
      ],
      wired(
        ["in-0:out", "module-1:i0"],
        ["in-1:out", "module-1:i1"],
        ["module-1:o0", "module-2:i0"],
        ["in-2:out", "module-2:i1"],
        ["module-2:o0", "out-0:in"],
      ),
    ),
    reference: null,
    composition: { moduleKeys: [PRESS_AND] },
  };
}

/** The campaign, in order. Frozen. */
export const MISSIONS: readonly Mission[] = deepFreeze([
  loadingGate(),
  diverter(),
  press(),
]);
