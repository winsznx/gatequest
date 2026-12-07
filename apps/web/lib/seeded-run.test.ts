import {
  type CuratedModule,
  FALLBACK_SEED_HOST,
  getModule,
  resolveCuratedCircuit,
  type SeededComposition,
  type SeedHost,
} from "@gatequest/content";
import {
  type Address,
  type CircuitClosure,
  type Element,
  encodeNetlist,
} from "@gatequest/tapeout";
import { bytesToHex } from "viem";
import { describe, expect, it } from "vitest";
import { checkSeededParent, type SeedCheckInput } from "./seeded-run";

const AND = getModule("and-gatesmith-1");
const OTHER_AND = getModule("and-policy-1");

/** The GateQuest processor createCPU made on the fork in evidence/chain/fork-rehearsal-2026-10-19T22-19-13Z.json. */
const GATEQUEST_CPU: Address = "0x801D91fd7859344672eEfEeEb8730F22Aa817B08";
/** Synthetic author of that rehearsal; nobody holds its key. */
const SEEDER: Address = "0x02652D9B94AD7f4026c27D3EEaa87c1bBe6B95B1";

const HOST: SeedHost = {
  cpu: GATEQUEST_CPU,
  name: "GateQuest",
  kind: "gatequest",
};

function and3(module: CuratedModule): Element[] {
  const ref = {
    op: "REF" as const,
    cpu: module.cpu,
    id: BigInt(module.circuitId),
    nIns: 2,
    nOuts: 1,
  };
  return [
    { ...ref, ins: [2, 3] },
    { ...ref, ins: [5, 4] },
  ];
}

const PRESS_ELEMENTS = and3(AND);

const SEED: SeededComposition = {
  key: "press-interlock",
  missionId: "press",
  cpu: GATEQUEST_CPU,
  circuitId: "3",
  nIn: 3,
  nOut: 1,
  netlist: bytesToHex(encodeNetlist(PRESS_ELEMENTS)),
  refs: [
    {
      cpu: AND.cpu,
      circuitId: AND.circuitId,
      moduleKey: AND.key,
      author: "0x254e144269c1b42ACd3fbA92a7fa980B9fD4828b",
    },
  ],
  author: SEEDER,
  tapeoutBlock: 73_679_350,
  tapeoutTx:
    "0x407402bee88c4663f64ea2c4c3184277c381f32546c4bceaabc8a31776b49210",
  truthTable: [[0], [0], [0], [0], [0], [0], [0], [1]],
  pinnedAtBlock: 73_679_400,
};

function closureOf(elements: Element[], nIn = 3): CircuitClosure {
  return {
    root: { nIn, nOut: 1, nState: 0, elements },
    resolve: resolveCuratedCircuit,
    refs: [],
  };
}

function curatedAt(cpu: Address, id: bigint): CuratedModule | undefined {
  return [AND, OTHER_AND].find(
    (module) =>
      module.cpu.toLowerCase() === cpu.toLowerCase() &&
      module.circuitId === String(id),
  );
}

function input(overrides: Partial<SeedCheckInput> = {}): SeedCheckInput {
  return {
    seed: SEED,
    host: HOST,
    machine: { nIn: 3, nOut: 1 },
    closure: closureOf(PRESS_ELEMENTS),
    curatedAt,
    resolveCurated: resolveCuratedCircuit,
    ...overrides,
  };
}

describe("checkSeededParent", () => {
  it("accepts the pinned parent and credits its REF children to other authors", () => {
    // #given
    const check = input();
    // #when
    const verdict = checkSeededParent(check);
    // #then
    expect(verdict).toEqual({
      ok: true,
      authors: "other-authors",
      table: [[0], [0], [0], [0], [0], [0], [0], [1]],
      children: [AND],
    });
  });

  it("refuses a netlist that differs from the one pinned", () => {
    // #given
    const elements = PRESS_ELEMENTS.toReversed();
    // #when
    const verdict = checkSeededParent(input({ closure: closureOf(elements) }));
    // #then
    expect(verdict.ok).toBe(false);
  });

  it("refuses a parent whose REF records point at other modules", () => {
    // #given
    const elements = and3(OTHER_AND);
    const seed = {
      ...SEED,
      netlist: bytesToHex(encodeNetlist(elements)),
    };
    // #when
    const verdict = checkSeededParent(
      input({ seed, closure: closureOf(elements) }),
    );
    // #then
    expect(verdict).toEqual({
      ok: false,
      problems: [
        "Its REF records point at #1 on 0x6F74…90E8, not at the modules this mission hands out.",
      ],
    });
  });

  it("refuses a parent on another processor", () => {
    // #given
    const host = { ...HOST, cpu: AND.cpu };
    // #when
    const verdict = checkSeededParent(input({ host }));
    // #then
    expect(verdict).toEqual({
      ok: false,
      problems: [
        "The parent is not on GateQuest, the processor GateQuest seeds on.",
      ],
    });
  });

  it("accepts a parent on CPU #0 while CPU #0 is the seed host", () => {
    // #given
    const host: SeedHost = { ...FALLBACK_SEED_HOST, kind: "fallback" };
    const seed = { ...SEED, cpu: FALLBACK_SEED_HOST.cpu };
    // #when
    const verdict = checkSeededParent(input({ host, seed }));
    // #then
    expect(verdict.ok).toBe(true);
  });

  it("refuses a parent off CPU #0 while CPU #0 is the seed host", () => {
    // #given
    const host: SeedHost = { ...FALLBACK_SEED_HOST, kind: "fallback" };
    // #when
    const verdict = checkSeededParent(input({ host }));
    // #then
    expect(verdict).toEqual({
      ok: false,
      problems: [
        "The parent is not on OnlyTestXLayer, the processor GateQuest seeds on.",
      ],
    });
  });

  it("refuses a parent that does not fit the machine", () => {
    // #given
    const machine = { nIn: 2, nOut: 2 };
    // #when
    const verdict = checkSeededParent(input({ machine }));
    // #then
    expect(verdict).toEqual({
      ok: false,
      problems: [
        "It has 3 inputs and 1 output, but this machine has 2 inputs and 2 outputs.",
      ],
    });
  });

  it("makes no cross-author claim when the parent's author taped out a child", () => {
    // #given
    const seed = {
      ...SEED,
      author: "0x254e144269c1b42ACd3fbA92a7fa980B9fD4828b",
    } as const;
    // #when
    const verdict = checkSeededParent(input({ seed }));
    // #then
    expect(verdict).toMatchObject({ ok: true, authors: "same-author" });
  });

  it("makes no cross-author claim when a child's author is not pinned", () => {
    // #given
    const anonymous = (cpu: Address, id: bigint): CuratedModule | undefined => {
      const module = curatedAt(cpu, id);
      return module ? { ...module, author: null } : undefined;
    };
    // #when
    const verdict = checkSeededParent(input({ curatedAt: anonymous }));
    // #then
    expect(verdict).toMatchObject({ ok: true, authors: "unknown" });
  });
});
