import {
  type Bit,
  checkNetlist,
  circuitStats,
  decodeNetlist,
  encodeNetlist,
  indexToBits,
  type Netlist,
  truthTable,
} from "@gatequest/tapeout";
import { describe, expect, it } from "vitest";
import { bytesToHex, hexToBytes } from "./hex";
import {
  CURATED_MODULES,
  CURATED_REGISTRY,
  getModule,
  resolveCuratedCircuit,
  toModuleBinding,
} from "./modules";
import raw from "./modules.generated.json" with { type: "json" };
import { curatedRegistrySchema } from "./modules-schema";
import type { CuratedModule, CuratedModuleFunction } from "./types";

type Oracle = (inputs: readonly Bit[]) => Bit[];

const bit = (value: boolean): Bit => (value ? 1 : 0);

/** Plain Boolean definitions, written independently of the classifier in scripts/pin-modules.mjs. */
const ORACLES: readonly {
  name: CuratedModuleFunction;
  nIn: number;
  nOut: number;
  fn: Oracle;
}[] = [
  { name: "AND", nIn: 2, nOut: 1, fn: ([a, b]) => [bit(a === 1 && b === 1)] },
  { name: "OR", nIn: 2, nOut: 1, fn: ([a, b]) => [bit(a === 1 || b === 1)] },
  { name: "XOR", nIn: 2, nOut: 1, fn: ([a, b]) => [bit(a !== b)] },
  {
    name: "NAND",
    nIn: 2,
    nOut: 1,
    fn: ([a, b]) => [bit(!(a === 1 && b === 1))],
  },
  {
    name: "NOR",
    nIn: 2,
    nOut: 1,
    fn: ([a, b]) => [bit(!(a === 1 || b === 1))],
  },
  { name: "XNOR", nIn: 2, nOut: 1, fn: ([a, b]) => [bit(a === b)] },
  { name: "NOT", nIn: 1, nOut: 1, fn: ([a]) => [bit(a !== 1)] },
  {
    name: "HALF_ADDER",
    nIn: 2,
    nOut: 2,
    fn: ([a, b]) => [bit(a !== b), bit(a === 1 && b === 1)],
  },
];

function tableOf(fn: Oracle, nIn: number): Bit[][] {
  return Array.from({ length: 2 ** nIn }, (_, index) =>
    fn(indexToBits(index, nIn)),
  );
}

function netlistOf(module: CuratedModule): Netlist {
  return {
    nIn: module.nIn,
    nOut: module.nOut,
    elements: decodeNetlist(hexToBytes(module.netlist), module.nIn),
  };
}

/** What the function field must say for this table: a named function, else COMPOSED or OTHER. */
function functionOf(
  netlist: Netlist,
  table: readonly (readonly Bit[])[],
): CuratedModuleFunction {
  const named = ORACLES.find(
    (oracle) =>
      oracle.nIn === netlist.nIn &&
      oracle.nOut === netlist.nOut &&
      JSON.stringify(tableOf(oracle.fn, oracle.nIn)) === JSON.stringify(table),
  );
  if (named !== undefined) return named.name;
  return netlist.elements.some((element) => element.op === "REF")
    ? "COMPOSED"
    : "OTHER";
}

function pinNamesFor(module: CuratedModule): {
  inputNames: string[];
  outputNames: string[];
} {
  switch (module.function) {
    case "HALF_ADDER":
      return { inputNames: ["A", "B"], outputNames: ["Sum", "Carry"] };
    case "NOT":
      return { inputNames: ["A"], outputNames: ["Y"] };
    case "COMPOSED":
    case "OTHER":
      return {
        inputNames: Array.from({ length: module.nIn }, (_, i) => `In ${i}`),
        outputNames: Array.from({ length: module.nOut }, (_, i) => `Out ${i}`),
      };
    default:
      return { inputNames: ["A", "B"], outputNames: ["Y"] };
  }
}

function withModule(
  key: string,
  change: (module: Record<string, unknown>) => void,
): unknown {
  const copy = structuredClone(raw);
  const module = copy.modules.find((entry) => entry.key === key);
  if (module === undefined) throw new Error(`fixture has no ${key}`);
  change(module);
  return copy;
}

describe("curated registry", () => {
  it("passes the registry schema exactly as generated", () => {
    // #when
    const result = curatedRegistrySchema.safeParse(raw);

    // #then
    expect(result.success).toBe(true);
  });

  it("serves the generated file as it is, since the app loads it without parsing", () => {
    // #when
    const parsed = curatedRegistrySchema.parse(raw);

    // #then
    expect(CURATED_REGISTRY).toEqual(parsed);
  });

  it("rejects a module whose truth table misses a row", () => {
    // #given
    const broken = withModule("and-gatesmith-1", (module) => {
      module.truthTable = [[0], [0], [0]];
    });

    // #when
    const result = curatedRegistrySchema.safeParse(broken);

    // #then
    expect(result.success).toBe(false);
  });

  it("rejects a REF parent whose child is not curated", () => {
    // #given
    const broken = withModule("trace-243-2", (module) => {
      module.refs = [
        { cpu: "0x7761cE17a2e75C6910f1D5a77E6F66CD9Ca1274a", circuitId: "9" },
      ];
    });

    // #when
    const result = curatedRegistrySchema.safeParse(broken);

    // #then
    expect(result.success).toBe(false);
  });

  it("rejects a circuit id that is not a decimal number without throwing", () => {
    // #given
    const broken = withModule("or-cerebr-2", (module) => {
      module.circuitId = "0x2";
    });

    // #when
    const result = curatedRegistrySchema.safeParse(broken);

    // #then
    expect(result.success).toBe(false);
  });

  it("rejects a module pinned at another block", () => {
    // #given
    const broken = withModule("xor-tapeout-1", (module) => {
      module.pinnedAtBlock = CURATED_REGISTRY.pinnedAtBlock - 1;
    });

    // #when
    const result = curatedRegistrySchema.safeParse(broken);

    // #then
    expect(result.success).toBe(false);
  });

  it("holds the curated set in registry order", () => {
    // #when
    const keys = CURATED_MODULES.map((module) => module.key);

    // #then
    expect(keys).toEqual([
      "and-gatesmith-1",
      "and-policy-1",
      "and-cerebr-1",
      "or-cerebr-2",
      "xor-tapeout-1",
      "xor-fab-53",
      "half-adder-39-2",
      "trace-243-1",
      "trace-243-2",
    ]);
  });

  it("is frozen, so a screen cannot change a pinned module", () => {
    // #given
    const module = getModule("xor-tapeout-1");

    // #when
    const frozen = [
      Object.isFrozen(module),
      Object.isFrozen(module.truthTable),
      Object.isFrozen(module.truthTable[0]),
      Object.isFrozen(CURATED_MODULES),
    ];

    // #then
    expect(frozen).toEqual([true, true, true, true]);
  });

  it("keeps the composed example's child on chain under a different author", () => {
    // #given
    const parent = getModule("trace-243-2");
    const child = getModule("trace-243-1");

    // #when
    const facts = {
      refs: parent.refs,
      refOnly: netlistOf(parent).elements.every((e) => e.op === "REF"),
      crossAuthor:
        parent.author !== null &&
        child.author !== null &&
        parent.author.address !== child.author.address,
    };

    // #then
    expect(facts).toEqual({
      refs: [{ cpu: child.cpu, circuitId: child.circuitId }],
      refOnly: true,
      crossAuthor: true,
    });
  });
});

describe.each(
  CURATED_MODULES.map((module) => [module.key, module] as const),
)("%s", (_key, module) => {
  it("re-encodes its pinned netlist to the same bytes", () => {
    // #when
    const elements = decodeNetlist(hexToBytes(module.netlist), module.nIn);

    // #then
    expect(bytesToHex(encodeNetlist(elements))).toBe(
      module.netlist.toLowerCase(),
    );
  });

  it("is well-formed with its REF children taken from the registry", () => {
    // #when
    const issues = checkNetlist(netlistOf(module), resolveCuratedCircuit);

    // #then
    expect(issues).toEqual([]);
  });

  it("flattens to its pinned gate count and state size", () => {
    // #when
    const stats = circuitStats(netlistOf(module), resolveCuratedCircuit);

    // #then
    expect(stats).toEqual({
      nState: module.nState,
      gateCount: module.gateCount,
    });
  });

  it("evaluates locally to its pinned chain truth table", () => {
    // #when
    const local = truthTable(netlistOf(module), resolveCuratedCircuit);

    // #then
    expect(local).toEqual(module.truthTable);
  });

  it("computes its declared function", () => {
    // #given
    const netlist = netlistOf(module);

    // #when
    const fn = functionOf(netlist, truthTable(netlist, resolveCuratedCircuit));

    // #then
    expect(fn).toBe(module.function);
  });

  it("names its pins after its function", () => {
    // #when
    const names = {
      inputNames: module.inputNames,
      outputNames: module.outputNames,
    };

    // #then
    expect(names).toEqual(pinNamesFor(module));
  });

  it("lists exactly the circuits its netlist REFs", () => {
    // #when
    const targets = netlistOf(module).elements.flatMap((element) =>
      element.op === "REF"
        ? [`${element.cpu.toLowerCase()}#${element.id}`]
        : [],
    );

    // #then
    expect([...new Set(targets)]).toEqual(
      module.refs.map((ref) => `${ref.cpu.toLowerCase()}#${ref.circuitId}`),
    );
  });
});

describe("getModule", () => {
  it("returns the module with that key", () => {
    // #when
    const module = getModule("or-cerebr-2");

    // #then
    expect([module.function, module.circuitId]).toEqual(["OR", "2"]);
  });

  it("throws for a key that is not curated", () => {
    // #when
    const lookup = (): CuratedModule => getModule("and-nowhere-9");

    // #then
    expect(lookup).toThrow(RangeError);
  });
});

describe("toModuleBinding", () => {
  it("copies identity, pins, names and the truth table", () => {
    // #given
    const module = getModule("half-adder-39-2");

    // #when
    const binding = toModuleBinding(module);

    // #then
    expect(binding).toEqual({
      chainId: 196,
      cpu: module.cpu,
      circuitId: module.circuitId,
      nIn: 2,
      nOut: 2,
      label: module.label,
      inputNames: ["A", "B"],
      outputNames: ["Sum", "Carry"],
      truthTable: module.truthTable,
    });
  });

  it("returns arrays the editor can change without touching the registry", () => {
    // #given
    const binding = toModuleBinding(getModule("and-gatesmith-1"));

    // #when
    const frozen = [
      Object.isFrozen(binding.inputNames),
      Object.isFrozen(binding.outputNames),
      Object.isFrozen(binding.truthTable),
      Object.isFrozen(binding.truthTable?.[0]),
    ];

    // #then
    expect(frozen).toEqual([false, false, false, false]);
  });
});

describe("resolveCuratedCircuit", () => {
  it("resolves a curated module to its pinned netlist", () => {
    // #given
    const module = getModule("trace-243-1");

    // #when
    const circuit = resolveCuratedCircuit({
      cpu: module.cpu,
      id: BigInt(module.circuitId),
    });

    // #then
    expect(circuit).toEqual({ ...netlistOf(module), nState: 0 });
  });

  it("matches processor addresses in any letter case", () => {
    // #given
    const module = getModule("xor-tapeout-1");

    // #when
    const circuit = resolveCuratedCircuit({
      cpu: `0x${module.cpu.slice(2).toLowerCase()}`,
      id: 1n,
    });

    // #then
    expect(circuit?.elements.length).toBe(4);
  });

  it("knows nothing about circuits outside the registry", () => {
    // #given
    const module = getModule("xor-tapeout-1");

    // #when
    const circuit = resolveCuratedCircuit({ cpu: module.cpu, id: 2n });

    // #then
    expect(circuit).toBeUndefined();
  });
});
