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
  "half-adder": 28,
  beacon: 32,
};

/** The published AND module the press reuses. */
const PRESS_AND = "and-gatesmith-1";
/** The half adder's two bricks, by two different authors on two processors. */
const ADDER_XOR = "xor-tapeout-1";
const ADDER_AND = "and-gatesmith-1";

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

/**
 * "the XOR that 0x571d…aF15 taped out on processor OnlyTestXLayer", from the pinned registry. It
 * credits the address that taped the module out, never a person, and the address that owns it
 * only when no TapedOut log was located.
 */
function credit(key: string): string {
  const module = getModule(key);
  const by =
    module.author === null
      ? `that ${shortAddress(module.currentOwner)} owns`
      : `that ${shortAddress(module.author.address)} taped out`;
  return `the ${module.label} ${by} on processor ${module.cpuName}`;
}

/** 0x571d447f4f24688eC35Ccf07f1D6993655F6aF15 reads 0x571d…aF15, as the app shows addresses. */
function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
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
    seeded: null,
    memory: null,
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
    seeded: null,
    memory: null,
  };
}

function press(): Mission {
  const machine = MACHINES.press;
  const starter = starterBoard("press", machine);
  return {
    id: "press",
    order: 4,
    title: "Stamping press",
    summary: "Stamp only when the guard is closed and both buttons are held.",
    brief:
      "The press must never stamp while a hand could be under it. It may fire only when the guard is closed and both buttons are held. This time the parts tray has no NAND gates, just an AND module someone already published on X Layer. Use it twice. Your circuit becomes a parent that reuses their work through REF: a link that calls their published circuit by its address and number, instead of copying its gates.",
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
    seeded: { compositionKey: "press-interlock" },
    memory: null,
  };
}

function halfAdder(): Mission {
  const machine = MACHINES["half-adder-board"];
  const starter = starterBoard("half-adder", machine);
  return {
    id: "half-adder",
    order: 5,
    title: "Two authors, one adder",
    summary: "Add two bits with modules that two other authors published.",
    brief: `This board adds two bits. Sum shows the ones digit of A + B and Carry the twos digit, so 1 + 1 lights Carry alone. Your parts tray has no NAND gates, just two circuits already published on X Layer: ${credit(ADDER_XOR)}, and ${credit(ADDER_AND)}. Your adder becomes a parent that reuses both authors' work through REF, a link that calls each published circuit instead of copying its gates.`,
    machine: machine.id,
    concepts: ["Half adder", "Sum and carry", "REF composition"],
    expected: [
      [0, 0],
      [1, 0],
      [1, 0],
      [0, 1],
    ],
    palette: { nand: false, moduleKeys: [ADDER_XOR, ADDER_AND] },
    starter,
    lockedNodeIds: starter.nodes.map((node) => node.id),
    hints: [
      "Try all four combinations of A and B. Sum should light when exactly one input is 1, and Carry only when both are.",
      "A + B is 0, 1 or 2. Sum is the ones digit of the answer and Carry the twos digit, so 2 is Carry on and Sum off.",
      "Sum follows the diverter's rule and Carry the loading gate's. One input can feed both modules at once.",
      "XOR(A, B) on Sum and AND(A, B) on Carry add the two bits: 1 + 1 gives Sum 0 and Carry 1.",
    ],
    solution: solutionBoard(
      "half-adder",
      starter,
      [
        curatedModule("module-1", ADDER_XOR, 16, 0),
        curatedModule("module-2", ADDER_AND, 16, 8),
      ],
      wired(
        ["in-0:out", "module-1:i0"],
        ["in-1:out", "module-1:i1"],
        ["in-0:out", "module-2:i0"],
        ["in-1:out", "module-2:i1"],
        ["module-1:o0", "out-0:in"],
        ["module-2:o0", "out-1:in"],
      ),
    ),
    reference: null,
    composition: { moduleKeys: [ADDER_XOR, ADDER_AND] },
    seeded: { compositionKey: "two-author-half-adder" },
    memory: null,
  };
}

/**
 * Circuit #2 on "Remembrance Seal" (CPU #183): one LATCH and seven NANDs. Its step() gives
 * newState = A OR (state AND B) and outputs the stored bit, on all 8 rows at X Layer block
 * 77,886,719 (evidence/chain/latch-step-2026-12-07T15-02-41Z.json).
 */
const BEACON_REFERENCE = {
  cpu: "0x0DBa1BcB8Abdc1BE2A0a2F9d9DDc745f32297239",
  cpuIndex: 183,
  cpuName: "Remembrance Seal",
  circuitId: "2",
  owner: "0xa66f492F6f4A5a2B028F18355B63ce240940E0E5",
  nIn: 2,
  nOut: 1,
  nState: 1,
  netlist:
    "0x010000090000000400000300000005000005000000020000020000000600000600000007000008000000040000040000000a00000a",
  evidence: "evidence/chain/latch-step-2026-12-07T15-02-41Z.json",
} as const;

function beacon(): Mission {
  const machine = MACHINES.beacon;
  const starter = starterBoard("beacon", machine);
  return {
    id: "beacon",
    order: 3,
    title: "Alarm beacon",
    summary: "Make the beacon remember an alarm until Keep lit is let go.",
    brief:
      "When the alarm trips, the beacon lights at the next beat and stays lit as long as Keep lit is held, even after the alarm stops. Let go of Keep lit and it goes dark at the next beat. The beacon remembers one bit. Your board sees that bit as Beacon now, and you wire what it should become: Next beat. Step moves Next beat into Beacon now, the way a latch does.",
    machine: machine.id,
    concepts: ["Memory", "Current state and next state", "LATCH"],
    // Row i packs Alarm (bit 0), Keep lit (bit 1) and Beacon now (bit 2).
    expected: [[0], [1], [0], [1], [0], [1], [1], [1]],
    palette: { nand: true, moduleKeys: [] },
    starter,
    lockedNodeIds: starter.nodes.map((node) => node.id),
    hints: [
      "Next beat should be 1 when the alarm trips, and also when the beacon is lit now and Keep lit is held.",
      "That is Alarm OR (Beacon now AND Keep lit). A NAND of Beacon now and Keep lit is the opposite of the AND part.",
      "A OR X is NAND(NOT A, NOT X). NOT A is a NAND with Alarm on both inputs, and NOT X is the NAND you already have.",
      "NAND(NAND(Alarm, Alarm), NAND(Beacon now, Keep lit)) on Next beat remembers the alarm while Keep lit is held.",
    ],
    solution: solutionBoard(
      "beacon",
      starter,
      [nand("nand-1", 13, 0), nand("nand-2", 13, 12), nand("nand-3", 23, 6)],
      wired(
        ["in-0:out", "nand-1:a"],
        ["in-0:out", "nand-1:b"],
        ["in-2:out", "nand-2:a"],
        ["in-1:out", "nand-2:b"],
        ["nand-1:out", "nand-3:a"],
        ["nand-2:out", "nand-3:b"],
        ["nand-3:out", "out-0:in"],
      ),
    ),
    reference: null,
    composition: null,
    seeded: null,
    memory: { stateBits: 1, reference: BEACON_REFERENCE },
  };
}

/** The campaign, in order. Frozen. */
export const MISSIONS: readonly Mission[] = deepFreeze([
  loadingGate(),
  diverter(),
  beacon(),
  press(),
  halfAdder(),
]);
