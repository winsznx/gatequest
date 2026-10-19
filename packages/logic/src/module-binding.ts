import { type Bit, X_LAYER } from "@gatequest/tapeout";
import { CIRCUIT_LIMITS, MAX_MODULE_PINS } from "./limits";
import type { ModuleBinding } from "./types";

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const DECIMAL_ID = /^[1-9][0-9]*$/;
const MAX_CIRCUIT_ID = 2n ** 64n - 1n;

/**
 * Why a module binding cannot be trusted, as a clause that follows the module's
 * label ("XOR has 3 input names for 2 inputs"), or undefined when it is consistent.
 */
export function moduleProblem(module: ModuleBinding): string | undefined {
  // A REF record has no chain field, so X Layer would read another chain's
  // (cpu, id) as whatever that pair names on X Layer.
  if (module.chainId !== X_LAYER.chainId) {
    return `is bound to chain ${module.chainId}, and only ${X_LAYER.name} (${X_LAYER.chainId}) modules can be used`;
  }
  if (!ADDRESS.test(module.cpu)) {
    return `points to an invalid processor address (${module.cpu})`;
  }
  if (!isCircuitId(module.circuitId)) {
    return `has an invalid circuit id ("${module.circuitId}")`;
  }
  if (!isPinCount(module.nIn, 0)) {
    return `has an invalid input count (${module.nIn})`;
  }
  if (!isPinCount(module.nOut, 1)) {
    return `has an invalid output count (${module.nOut})`;
  }
  if (module.inputNames.length !== module.nIn) {
    return `has ${module.inputNames.length} input names for ${module.nIn} inputs`;
  }
  if (module.outputNames.length !== module.nOut) {
    return `has ${module.outputNames.length} output names for ${module.nOut} outputs`;
  }
  return truthTableProblem(module);
}

/**
 * The chain circuit a consistent binding names. Addresses compare without case,
 * and a valid circuit id has only one spelling.
 */
export function moduleCircuitKey(module: ModuleBinding): string {
  return `${module.cpu.toLowerCase()}/${module.circuitId}`;
}

/**
 * How consistent bindings of one chain circuit disagree, as a clause that
 * follows their names, or undefined when they agree. TapeOut checks every REF's
 * pin counts against the circuit it names (TAP-02 §3, condition 6), so two
 * counts mean one REF reverts. Labels and pin names are the editor's own and
 * an unread truth table conflicts with nothing.
 */
export function moduleDisagreement(
  modules: readonly ModuleBinding[],
): string | undefined {
  const [first, ...rest] = modules;
  if (first === undefined) return undefined;
  if (rest.some(({ nIn, nOut }) => nIn !== first.nIn || nOut !== first.nOut)) {
    return "disagree about how many inputs and outputs it has, so this circuit can't be published";
  }
  const [table, ...others] = modules.flatMap(({ truthTable }) =>
    truthTable === undefined ? [] : [truthTable],
  );
  if (table !== undefined && others.some((other) => !sameTable(table, other))) {
    return "have different truth tables for it, so at least one of them shows the wrong outputs";
  }
  return undefined;
}

/**
 * The cached truth table when it can drive local evaluation: pin counts in range,
 * at most CIRCUIT_LIMITS.moduleInputs inputs, and exactly 2^nIn rows of nOut bits.
 */
export function usableTruthTable(
  module: ModuleBinding,
): readonly (readonly Bit[])[] | undefined {
  if (module.truthTable === undefined) return undefined;
  if (!isPinCount(module.nIn, 0) || !isPinCount(module.nOut, 1)) {
    return undefined;
  }
  if (module.nIn > CIRCUIT_LIMITS.moduleInputs) return undefined;
  return truthTableProblem(module) === undefined
    ? module.truthTable
    : undefined;
}

function truthTableProblem(module: ModuleBinding): string | undefined {
  const table: unknown = module.truthTable;
  if (table === undefined) return undefined;
  const rows = 2 ** module.nIn;
  if (!Array.isArray(table) || table.length !== rows) {
    const found = Array.isArray(table) ? table.length : 0;
    return `has a truth table with ${found} rows, but ${module.nIn} inputs need ${rows}`;
  }
  const bad = table.findIndex(
    (row: unknown) =>
      !Array.isArray(row) ||
      row.length !== module.nOut ||
      row.some((bit: unknown) => bit !== 0 && bit !== 1),
  );
  if (bad !== -1) {
    return `has a truth table whose row ${bad} is not ${module.nOut} bits`;
  }
  return undefined;
}

function sameTable(
  a: readonly (readonly Bit[])[],
  b: readonly (readonly Bit[])[],
): boolean {
  return (
    a.length === b.length &&
    a.every((row, i) => {
      const other = b[i];
      return (
        other !== undefined &&
        row.length === other.length &&
        row.every((bit, j) => bit === other[j])
      );
    })
  );
}

function isPinCount(count: number, min: number): boolean {
  return Number.isInteger(count) && count >= min && count <= MAX_MODULE_PINS;
}

function isCircuitId(id: string): boolean {
  return DECIMAL_ID.test(id) && BigInt(id) <= MAX_CIRCUIT_ID;
}
