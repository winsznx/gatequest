import {
  type Circuit,
  type CircuitNode,
  type CompileResult,
  checkMission,
  compile,
  verifyCompiled,
} from "@gatequest/logic";
import {
  type Bit,
  type CircuitResolver,
  decodeNetlist,
  indexToBits,
  truthTable as netlistTruthTable,
  type ResolvedCircuit,
} from "@gatequest/tapeout";
import { describe, expect, it } from "vitest";
import { hexToBytes } from "./hex";
import { MACHINES } from "./machines";
import { MISSIONS } from "./missions";
import { CURATED_MODULES, getModule } from "./modules";
import type { Mission, MissionId } from "./types";

type Oracle = (inputs: readonly Bit[]) => Bit[];
type Compiled = Extract<CompileResult, { ok: true }>;

const bit = (value: boolean): Bit => (value ? 1 : 0);

/** Each mission's rule as a plain Boolean function, independent of the mission tables. */
const RULES: Record<MissionId, { nIn: number; fn: Oracle }> = {
  "loading-gate": { nIn: 2, fn: ([a, b]) => [bit(a === 1 && b === 1)] },
  diverter: { nIn: 2, fn: ([a, b]) => [bit(a !== b)] },
  press: { nIn: 3, fn: ([a, b, c]) => [bit(a === 1 && b === 1 && c === 1)] },
};

function tableOf({ nIn, fn }: { nIn: number; fn: Oracle }): Bit[][] {
  return Array.from({ length: 2 ** nIn }, (_, index) =>
    fn(indexToBits(index, nIn)),
  );
}

function mission(id: MissionId): Mission {
  const found = MISSIONS.find((candidate) => candidate.id === id);
  if (found === undefined) throw new Error(`no mission ${id}`);
  return found;
}

function compiled(circuit: Circuit): Compiled {
  const result = compile(circuit);
  if (!result.ok) {
    throw new Error(
      `expected the circuit to compile: ${result.issues.map((issue) => issue.message).join(" ")}`,
    );
  }
  return result;
}

function moduleNodes(
  circuit: Circuit,
): Extract<CircuitNode, { kind: "MODULE" }>[] {
  return circuit.nodes.filter(
    (node): node is Extract<CircuitNode, { kind: "MODULE" }> =>
      node.kind === "MODULE",
  );
}

/** The curated key of a placed module, found by its chain identity. */
function curatedKeyOf(node: Extract<CircuitNode, { kind: "MODULE" }>): string {
  const match = CURATED_MODULES.find(
    (module) =>
      module.cpu.toLowerCase() === node.module.cpu.toLowerCase() &&
      module.circuitId === node.module.circuitId,
  );
  return match?.key ?? `uncurated ${node.module.cpu} #${node.module.circuitId}`;
}

describe.each(
  MISSIONS.map((entry) => [entry.id, entry] as const),
)("%s", (id, entry) => {
  it("expects the table of its Boolean rule", () => {
    // #when
    const rule = tableOf(RULES[id]);

    // #then
    expect(entry.expected).toEqual(rule);
  });

  it("drives a machine whose ports match the expected table", () => {
    // #given
    const machine = MACHINES[entry.machine];

    // #when
    const shape = [2 ** machine.inputs.length, machine.outputs.length];

    // #then
    expect(shape).toEqual([entry.expected.length, entry.expected[0]?.length]);
  });

  it("is solved by its solution", () => {
    // #when
    const check = checkMission(entry.solution, entry.expected);

    // #then
    expect(check.passed).toBe(true);
  });

  it("compiles its solution", () => {
    // #when
    const result = compile(entry.solution);

    // #then
    expect(result.ok).toBe(true);
  });

  it("is not solved by its starter board", () => {
    // #when
    const check = checkMission(entry.starter, entry.expected);

    // #then
    expect(check.passed).toBe(false);
  });

  it("starts with only the machine's terminals, numbered in pin order", () => {
    // #given
    const machine = MACHINES[entry.machine];

    // #when
    const terminals = entry.starter.nodes.map((node) =>
      node.kind === "INPUT" || node.kind === "OUTPUT"
        ? [node.id, node.kind, node.index, node.name, node.label]
        : [node.id, node.kind],
    );

    // #then
    expect(terminals).toEqual([
      ...machine.inputs.map((input, i) => [
        `in-${i}`,
        "INPUT",
        i,
        input.name,
        input.label,
      ]),
      ...machine.outputs.map((output, i) => [
        `out-${i}`,
        "OUTPUT",
        i,
        output.name,
        output.label,
      ]),
    ]);
  });

  it("starts with no wires", () => {
    // #when
    const wires = entry.starter.wires;

    // #then
    expect(wires).toEqual([]);
  });

  it("locks every starter terminal", () => {
    // #when
    const starterIds = entry.starter.nodes.map((node) => node.id);

    // #then
    expect(entry.lockedNodeIds).toEqual(starterIds);
  });

  it("places its boards on the 12px editor grid", () => {
    // #when
    const offGrid = [...entry.starter.nodes, ...entry.solution.nodes].filter(
      (node) => node.position.x % 12 !== 0 || node.position.y % 12 !== 0,
    );

    // #then
    expect(offGrid).toEqual([]);
  });

  it("keeps the starter terminals unchanged in its solution", () => {
    // #when
    const terminals = entry.solution.nodes.filter(
      (node) => node.kind === "INPUT" || node.kind === "OUTPUT",
    );

    // #then
    expect(terminals).toEqual(entry.starter.nodes);
  });

  it("builds its solution only from parts in its palette", () => {
    // #when
    const parts = entry.solution.nodes.flatMap((node) => {
      if (node.kind === "NAND") return entry.palette.nand ? [] : [node.id];
      if (node.kind !== "MODULE") return [];
      return entry.palette.moduleKeys.includes(curatedKeyOf(node))
        ? []
        : [node.id];
    });

    // #then
    expect(parts).toEqual([]);
  });

  it("names only curated modules", () => {
    // #given
    const keys = [
      ...entry.palette.moduleKeys,
      ...(entry.reference ? [entry.reference.moduleKey] : []),
      ...(entry.composition?.moduleKeys ?? []),
    ];

    // #when
    const lookups = (): unknown => keys.map(getModule);

    // #then
    expect(lookups).not.toThrow();
  });

  it("gives at least three conceptual hints before the solution hint", () => {
    // #when
    const conceptual = entry.hints.slice(0, -1);

    // #then
    expect(conceptual.length).toBeGreaterThanOrEqual(3);
  });
});

describe("references", () => {
  it.each([
    ["loading-gate", "and-gatesmith-1"],
    ["diverter", "xor-tapeout-1"],
  ] as const)("%s compares against %s, whose chain table is the mission's", (id, key) => {
    // #given
    const entry = mission(id);

    // #when
    const reference = entry.reference?.moduleKey;

    // #then
    expect([reference, getModule(key).truthTable]).toEqual([
      key,
      entry.expected,
    ]);
  });

  it("press has no reference module, only a composition", () => {
    // #given
    const entry = mission("press");

    // #when
    const links = [entry.reference, entry.composition];

    // #then
    expect(links).toEqual([null, { moduleKeys: ["and-gatesmith-1"] }]);
  });
});

describe("loading-gate solution", () => {
  it("compiles to two NANDs with no buffering", () => {
    // #when
    const result = compiled(mission("loading-gate").solution);

    // #then
    expect([result.nandCount, result.refCount, result.bufferedOutputs]).toEqual(
      [2, 0, 0],
    );
  });
});

describe("diverter solution", () => {
  it("compiles to the same bytes as its reference circuit on X Layer", () => {
    // #when
    const result = compiled(mission("diverter").solution);

    // #then
    expect(result.bytes).toBe(getModule("xor-tapeout-1").netlist);
  });
});

describe("press solution", () => {
  const and = getModule("and-gatesmith-1");
  const andCircuit: ResolvedCircuit = {
    nIn: and.nIn,
    nOut: and.nOut,
    nState: and.nState,
    elements: decodeNetlist(hexToBytes(and.netlist), and.nIn),
  };
  /** Built here from the pinned bytes, independent of resolveCuratedCircuit. */
  const pinnedAnd: CircuitResolver = (ref) =>
    ref.cpu.toLowerCase() === and.cpu.toLowerCase() &&
    ref.id === BigInt(and.circuitId)
      ? andCircuit
      : undefined;

  it("compiles to a REF-only netlist: two REFs and no NANDs", () => {
    // #when
    const result = compiled(mission("press").solution);

    // #then
    expect({ nandCount: result.nandCount, refCount: result.refCount }).toEqual({
      nandCount: 0,
      refCount: 2,
    });
  });

  it("points both REFs at the published AND module", () => {
    // #when
    const targets = compiled(mission("press").solution).netlist.elements.map(
      (element) =>
        element.op === "REF" ? `${element.cpu}#${element.id}` : element.op,
    );

    // #then
    expect(targets).toEqual([`${and.cpu}#1`, `${and.cpu}#1`]);
  });

  it("verifies against the pinned AND netlist", () => {
    // #given
    const solution = mission("press").solution;

    // #when
    const verdict = verifyCompiled(solution, compiled(solution), pinnedAnd);

    // #then
    expect(verdict).toEqual({
      equivalent: true,
      mismatchedRows: [],
      unresolved: [],
    });
  });

  it("evaluates under TapeOut semantics to a three-input AND", () => {
    // #when
    const rows = netlistTruthTable(
      compiled(mission("press").solution).netlist,
      pinnedAnd,
    );

    // #then
    expect(rows).toEqual(tableOf(RULES.press));
  });

  it("lists in its composition exactly the modules its solution reuses", () => {
    // #given
    const entry = mission("press");

    // #when
    const reused = [...new Set(moduleNodes(entry.solution).map(curatedKeyOf))];

    // #then
    expect(reused).toEqual(entry.composition?.moduleKeys);
  });
});

describe("MISSIONS", () => {
  it("runs the campaign in order", () => {
    // #when
    const order = MISSIONS.map((entry) => [entry.order, entry.id]);

    // #then
    expect(order).toEqual([
      [1, "loading-gate"],
      [2, "diverter"],
      [3, "press"],
    ]);
  });

  it("is frozen, so a screen cannot change a mission", () => {
    // #given
    const entry = mission("press");

    // #when
    const frozen = [
      Object.isFrozen(MISSIONS),
      Object.isFrozen(entry.starter.nodes),
      Object.isFrozen(entry.expected[0]),
    ];

    // #then
    expect(frozen).toEqual([true, true, true]);
  });
});
