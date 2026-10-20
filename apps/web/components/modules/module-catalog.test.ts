import { CURATED_MODULES } from "@gatequest/content";
import { describe, expect, it } from "vitest";
import {
  MODULE_FILTERS,
  MODULE_GROUPS,
  type ModuleFilterId,
  matchesFilter,
  pinSummary,
} from "./module-catalog";

function keysFor(filter: ModuleFilterId): string[] {
  return CURATED_MODULES.filter((module) => matchesFilter(module, filter)).map(
    (module) => module.key,
  );
}

describe("matchesFilter", () => {
  it.each<[ModuleFilterId, string[]]>([
    ["and", ["and-gatesmith-1", "and-policy-1", "and-cerebr-1"]],
    ["or", ["or-cerebr-2"]],
    ["xor", ["xor-tapeout-1", "xor-fab-53"]],
    ["half-adder", ["half-adder-39-2"]],
    ["composed", ["trace-243-2"]],
  ])("keeps the %s modules of the curated registry", (filter, keys) => {
    // #when
    const kept = keysFor(filter);
    // #then
    expect(kept).toEqual(keys);
  });

  it("keeps every module under All", () => {
    // #when
    const kept = keysFor("all");
    // #then
    expect(kept).toHaveLength(CURATED_MODULES.length);
  });
});

describe("library structure", () => {
  it("offers the filters in the order the library shows them", () => {
    // #when
    const labels = MODULE_FILTERS.map((filter) => filter.label);
    // #then
    expect(labels).toEqual([
      "All",
      "AND",
      "OR",
      "XOR",
      "Half adder",
      "Composed",
    ]);
  });

  it("has a group for every curated module", () => {
    // #given
    const categories = new Set(MODULE_GROUPS.map((group) => group.category));
    // #when
    const orphans = CURATED_MODULES.filter(
      (module) => !categories.has(module.category),
    );
    // #then
    expect(orphans).toEqual([]);
  });
});

describe("pinSummary", () => {
  it("names a gate's pins in order", () => {
    // #when
    const summary = pinSummary({ inputNames: ["A", "B"], outputNames: ["Y"] });
    // #then
    expect(summary).toBe("2 inputs (A, B), 1 output (Y)");
  });

  it("names every output of a multi-output module", () => {
    // #when
    const summary = pinSummary({
      inputNames: ["A", "B"],
      outputNames: ["Sum", "Carry"],
    });
    // #then
    expect(summary).toBe("2 inputs (A, B), 2 outputs (Sum, Carry)");
  });
});
