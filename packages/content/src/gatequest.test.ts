import { compile } from "@gatequest/logic";
import {
  checkNetlist,
  decodeNetlist,
  type Netlist,
  truthTable,
} from "@gatequest/tapeout";
import { describe, expect, it } from "vitest";
import e2eSeeds from "../../../tests/e2e/data/gatequest-seeds.json" with {
  type: "json",
};
import {
  FALLBACK_SEED_HOST,
  findSeededComposition,
  GATEQUEST_PROCESSOR,
  GATEQUEST_PROCESSOR_NAME,
  GATEQUEST_PROCESSOR_SYMBOL,
  SEED_HOST,
  SEEDED_COMPOSITIONS,
} from "./gatequest";
import raw from "./gatequest.generated.json" with { type: "json" };
import { gatequestSeedsSchema } from "./gatequest-schema";
import { hexToBytes } from "./hex";
import { MISSIONS } from "./missions";
import { getModule, resolveCuratedCircuit } from "./modules";
import type {
  GateQuestSeeds,
  Mission,
  SeededComposition,
  SeededCompositionRef,
} from "./types";

/**
 * Synthetic chain values. The schema only needs them well-formed and consistent with each other;
 * nothing here was read from X Layer. Netlists, REF targets and authors come from the missions and
 * the curated registry, which is what the schema checks them against.
 */
const PROCESSOR = "0x1111111111111111111111111111111111111111";
const TRANSISTORS = "0x2222222222222222222222222222222222222222";
const SEEDER = "0x3333333333333333333333333333333333333333";
const CREATE_TX = `0x${"a".repeat(64)}` as const;
const CREATED_AT = 73_700_000;
const PINNED_AT = 73_700_500;

function refTo(key: string): SeededCompositionRef {
  const module = getModule(key);
  if (module.author === null) throw new Error(`${key} has no pinned author`);
  return {
    cpu: module.cpu,
    circuitId: module.circuitId,
    moduleKey: key,
    author: module.author.address,
  };
}

/** A mission's worked solution as the seeding wallet would tape it out. */
function seeded(mission: Mission, circuitId: string): SeededComposition {
  const compiled = compile(mission.solution);
  if (!compiled.ok || mission.seeded === null) {
    throw new Error(`${mission.id} is not a seeded composition mission`);
  }
  return {
    key: mission.seeded.compositionKey,
    missionId: mission.id,
    cpu: PROCESSOR,
    circuitId,
    nIn: compiled.netlist.nIn,
    nOut: compiled.netlist.nOut,
    netlist: compiled.bytes,
    refs: (mission.composition?.moduleKeys ?? []).map(refTo),
    author: SEEDER,
    tapeoutBlock: CREATED_AT + Number(circuitId),
    tapeoutTx: `0x${circuitId.padStart(64, "0")}`,
    truthTable: mission.expected.map((row) => [...row]),
    pinnedAtBlock: PINNED_AT,
  };
}

function validSeeds(): GateQuestSeeds {
  return {
    format: "gatequest-seeds/1",
    processor: {
      cpu: PROCESSOR,
      transistors: TRANSISTORS,
      cpuIndex: 380,
      name: GATEQUEST_PROCESSOR_NAME,
      symbol: GATEQUEST_PROCESSOR_SYMBOL,
      creator: SEEDER,
      createdAtBlock: CREATED_AT,
      createTx: CREATE_TX,
      pinnedAtBlock: PINNED_AT,
    },
    compositions: MISSIONS.filter((mission) => mission.seeded !== null).map(
      (mission, index) => seeded(mission, String(index + 1)),
    ),
  };
}

/** Where the schema finds a problem in `input`, as dotted paths; [] when it accepts it. */
function issuePaths(input: unknown): string[] {
  const result = gatequestSeedsSchema.safeParse(input);
  return result.success
    ? []
    : result.error.issues.map((issue) => issue.path.join("."));
}

function changed(change: (seeds: GateQuestSeeds) => void): GateQuestSeeds {
  const seeds = validSeeds();
  change(seeds);
  return seeds;
}

function firstComposition(seeds: GateQuestSeeds): SeededComposition {
  const [composition] = seeds.compositions;
  if (composition === undefined) throw new Error("fixture has no parent");
  return composition;
}

describe("gatequestSeedsSchema", () => {
  it("accepts the committed seeds file exactly as generated", () => {
    // #when
    const paths = issuePaths(raw);

    // #then
    expect(paths).toEqual([]);
  });

  it("accepts the synthetic seeds the end-to-end tests build into their second app", () => {
    // #when
    const paths = issuePaths(e2eSeeds);

    // #then
    expect(paths).toEqual([]);
  });

  it("accepts the empty file a fresh checkout starts from", () => {
    // #given
    const empty = {
      format: "gatequest-seeds/1",
      processor: null,
      compositions: [],
    };

    // #when
    const paths = issuePaths(empty);

    // #then
    expect(paths).toEqual([]);
  });

  it("accepts parents on CPU #0 while no GateQuest processor is pinned", () => {
    // #given
    const seeds = changed((draft) => {
      draft.processor = null;
      for (const composition of draft.compositions) {
        composition.cpu = FALLBACK_SEED_HOST.cpu;
      }
    });

    // #when
    const paths = issuePaths(seeds);

    // #then
    expect(paths).toEqual([]);
  });

  it("rejects a parent on CPU #0 once a GateQuest processor is pinned", () => {
    // #given
    const seeds = changed((draft) => {
      firstComposition(draft).cpu = FALLBACK_SEED_HOST.cpu;
    });

    // #when
    const paths = issuePaths(seeds);

    // #then
    expect(paths).toContain("compositions.0.cpu");
  });

  it("accepts a processor and a parent for every seeded mission, built from its solution", () => {
    // #when
    const paths = issuePaths(validSeeds());

    // #then
    expect(paths).toEqual([]);
  });

  it.each([
    [
      "another format",
      (seeds: GateQuestSeeds) =>
        Object.assign(seeds, { format: "gatequest-seeds/2" }),
      "format",
    ],
    [
      "an unknown top-level field",
      (seeds: GateQuestSeeds) => Object.assign(seeds, { statement: "hi" }),
      "",
    ],
    [
      "a processor address that is not 20 bytes",
      (seeds: GateQuestSeeds) =>
        Object.assign(seeds.processor ?? {}, { cpu: "0x1234" }),
      "processor.cpu",
    ],
    [
      "a processor with another name",
      (seeds: GateQuestSeeds) =>
        Object.assign(seeds.processor ?? {}, { name: "GateSmith" }),
      "processor.name",
    ],
    [
      "a processor with another symbol",
      (seeds: GateQuestSeeds) =>
        Object.assign(seeds.processor ?? {}, { symbol: "GQS" }),
      "processor.symbol",
    ],
    [
      "a processor created after the block it is pinned at",
      (seeds: GateQuestSeeds) =>
        Object.assign(seeds.processor ?? {}, { createdAtBlock: PINNED_AT + 1 }),
      "processor.createdAtBlock",
    ],
    [
      "a parent off CPU #0 while no processor is pinned",
      (seeds: GateQuestSeeds) => Object.assign(seeds, { processor: null }),
      "compositions.0.cpu",
    ],
    [
      "a parent on another processor",
      (seeds: GateQuestSeeds) =>
        Object.assign(firstComposition(seeds), { cpu: TRANSISTORS }),
      "compositions.0.cpu",
    ],
    [
      "a parent taped out before the processor existed",
      (seeds: GateQuestSeeds) =>
        Object.assign(firstComposition(seeds), {
          tapeoutBlock: CREATED_AT - 1,
        }),
      "compositions.0.tapeoutBlock",
    ],
    [
      "a parent taped out after the block it is pinned at",
      (seeds: GateQuestSeeds) =>
        Object.assign(firstComposition(seeds), { tapeoutBlock: PINNED_AT + 1 }),
      "compositions.0.tapeoutBlock",
    ],
    [
      "a key no mission seeds",
      (seeds: GateQuestSeeds) =>
        Object.assign(firstComposition(seeds), { key: "full-adder" }),
      "compositions.0.key",
    ],
    [
      "a parent filed under another mission",
      (seeds: GateQuestSeeds) =>
        Object.assign(firstComposition(seeds), { missionId: "half-adder" }),
      "compositions.0.missionId",
    ],
    [
      "the same key twice",
      (seeds: GateQuestSeeds) =>
        Object.assign(seeds.compositions[1] ?? {}, {
          ...firstComposition(seeds),
          circuitId: "2",
        }),
      "compositions.1.key",
    ],
    [
      "a truth table missing a row",
      (seeds: GateQuestSeeds) =>
        Object.assign(firstComposition(seeds), {
          truthTable: firstComposition(seeds).truthTable.slice(1),
        }),
      "compositions.0.truthTable",
    ],
    [
      "a truth table that is not the mission's",
      (seeds: GateQuestSeeds) =>
        Object.assign(firstComposition(seeds), {
          truthTable: firstComposition(seeds).truthTable.map(() => [1]),
        }),
      "compositions.0.truthTable",
    ],
    [
      "netlist bytes that are not whole bytes",
      (seeds: GateQuestSeeds) =>
        Object.assign(firstComposition(seeds), { netlist: "0x024" }),
      "compositions.0.netlist",
    ],
    [
      "a netlist cut off inside a REF record",
      (seeds: GateQuestSeeds) =>
        Object.assign(firstComposition(seeds), {
          netlist: firstComposition(seeds).netlist.slice(0, 20),
        }),
      "compositions.0.netlist",
    ],
    [
      "a netlist with NAND records",
      (seeds: GateQuestSeeds) =>
        Object.assign(firstComposition(seeds), {
          netlist: `${firstComposition(seeds).netlist}00000002000003`,
        }),
      "compositions.0.netlist",
    ],
    [
      "refs that do not list the netlist's targets",
      (seeds: GateQuestSeeds) =>
        Object.assign(firstComposition(seeds), {
          refs: [refTo("xor-tapeout-1")],
        }),
      "compositions.0.refs",
    ],
    [
      "a REF target that is not curated",
      (seeds: GateQuestSeeds) =>
        Object.assign(firstComposition(seeds).refs[0] ?? {}, {
          moduleKey: "and-nowhere-9",
        }),
      "compositions.0.refs.0.moduleKey",
    ],
    [
      "a module author the registry does not pin",
      (seeds: GateQuestSeeds) =>
        Object.assign(firstComposition(seeds).refs[0] ?? {}, {
          author: TRANSISTORS,
        }),
      "compositions.0.refs.0.author",
    ],
    [
      "a parent by the author of the module it reuses",
      (seeds: GateQuestSeeds) =>
        Object.assign(firstComposition(seeds), {
          author: refTo("and-gatesmith-1").author,
        }),
      "compositions.0.refs.0.author",
    ],
  ])("rejects %s", (_case, change, path) => {
    // #given
    const seeds = changed(change);

    // #when
    const paths = issuePaths(seeds);

    // #then
    expect(paths).toContain(path);
  });
});

describe("GATEQUEST_PROCESSOR and SEEDED_COMPOSITIONS", () => {
  it("serve the generated file as it is, since the app loads it without parsing", () => {
    // #when
    const parsed = gatequestSeedsSchema.parse(raw);

    // #then
    expect([GATEQUEST_PROCESSOR, SEEDED_COMPOSITIONS]).toEqual([
      parsed.processor,
      parsed.compositions,
    ]);
  });

  it("are frozen, so a screen cannot change a pinned seed", () => {
    // #when
    const frozen = [
      Object.isFrozen(SEEDED_COMPOSITIONS),
      GATEQUEST_PROCESSOR === null || Object.isFrozen(GATEQUEST_PROCESSOR),
    ];

    // #then
    expect(frozen).toEqual([true, true]);
  });

  it("put every seeded parent on SEED_HOST, the pinned processor or else CPU #0", () => {
    // #given
    const expected = GATEQUEST_PROCESSOR?.cpu ?? FALLBACK_SEED_HOST.cpu;

    // #when
    const hosts = [
      SEED_HOST.cpu,
      ...SEEDED_COMPOSITIONS.map((composition) => composition.cpu),
    ].map((cpu) => cpu.toLowerCase());

    // #then
    expect(new Set(hosts)).toEqual(new Set([expected.toLowerCase()]));
  });

  it("evaluate every seeded parent locally to the truth table pinned from X Layer", () => {
    // #when
    const mismatched = SEEDED_COMPOSITIONS.filter((composition) => {
      const netlist: Netlist = {
        nIn: composition.nIn,
        nOut: composition.nOut,
        elements: decodeNetlist(
          hexToBytes(composition.netlist),
          composition.nIn,
        ),
      };
      return (
        checkNetlist(netlist, resolveCuratedCircuit).length > 0 ||
        JSON.stringify(truthTable(netlist, resolveCuratedCircuit)) !==
          JSON.stringify(composition.truthTable)
      );
    });

    // #then
    expect(mismatched).toEqual([]);
  });
});

describe("findSeededComposition", () => {
  it.each([
    "press-interlock",
    "two-author-half-adder",
  ] as const)("finds %s only among the pinned parents", (key) => {
    // #when
    const found = findSeededComposition(key);

    // #then
    expect(found).toEqual(
      SEEDED_COMPOSITIONS.find((composition) => composition.key === key) ??
        null,
    );
  });
});
