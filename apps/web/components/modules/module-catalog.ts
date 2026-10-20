import type {
  CuratedModule,
  CuratedModuleCategory,
  CuratedModuleFunction,
} from "@gatequest/content";

/** How the library groups and filters the curated registry. Categories and keys are editorial. */

export interface ModuleGroup {
  category: CuratedModuleCategory;
  title: string;
  description: string;
}

export const MODULE_GROUPS: readonly ModuleGroup[] = [
  {
    category: "two-input",
    title: "Two-input modules",
    description:
      "Gates with two inputs and one output. Missions hand these out as parts for the logic bay.",
  },
  {
    category: "composed",
    title: "Compositions on X Layer",
    description:
      "Deployed parent circuits whose netlists use other published circuits through REF.",
  },
  {
    category: "community",
    title: "Community",
    description: "Other published circuits worth opening.",
  },
];

export type ModuleFilterId =
  | "all"
  | "and"
  | "or"
  | "xor"
  | "half-adder"
  | "composed";

export interface ModuleFilter {
  id: ModuleFilterId;
  label: string;
}

export const MODULE_FILTERS: readonly ModuleFilter[] = [
  { id: "all", label: "All" },
  { id: "and", label: "AND" },
  { id: "or", label: "OR" },
  { id: "xor", label: "XOR" },
  { id: "half-adder", label: "Half adder" },
  { id: "composed", label: "Composed" },
];

const FILTER_FUNCTIONS: Record<
  Exclude<ModuleFilterId, "all" | "composed">,
  CuratedModuleFunction
> = {
  and: "AND",
  or: "OR",
  xor: "XOR",
  "half-adder": "HALF_ADDER",
};

export function matchesFilter(
  module: Pick<CuratedModule, "function" | "category">,
  filter: ModuleFilterId,
): boolean {
  switch (filter) {
    case "all":
      return true;
    case "composed":
      return module.category === "composed" || module.function === "COMPOSED";
    default:
      return module.function === FILTER_FUNCTIONS[filter];
  }
}

const FUNCTION_NAMES: Record<CuratedModuleFunction, string> = {
  AND: "AND gate",
  OR: "OR gate",
  XOR: "XOR gate",
  NAND: "NAND gate",
  NOR: "NOR gate",
  XNOR: "XNOR gate",
  NOT: "NOT gate",
  HALF_ADDER: "Half adder",
  COMPOSED: "Composition",
  OTHER: "Unnamed function",
};

/** What the module computes, in words. */
export function functionName(fn: CuratedModuleFunction): string {
  return FUNCTION_NAMES[fn];
}

/** "2 inputs (A, B), 1 output (Y)" */
export function pinSummary(
  module: Pick<CuratedModule, "inputNames" | "outputNames">,
): string {
  const side = (names: readonly string[], noun: string): string =>
    `${names.length} ${noun}${names.length === 1 ? "" : "s"} (${names.join(", ")})`;
  return `${side(module.inputNames, "input")}, ${side(module.outputNames, "output")}`;
}
