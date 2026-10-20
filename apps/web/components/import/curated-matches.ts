import { CURATED_MODULES, type CuratedModule } from "@gatequest/content";
import type { Signal } from "@gatequest/logic";
import type { Hex } from "@gatequest/tapeout";

export interface CuratedMatches {
  /** Modules whose pinned netlist bytes equal the compiled import. */
  sameBytes: CuratedModule[];
  /** Modules with the same pin counts and truth table but other netlist bytes. */
  sameTable: CuratedModule[];
}

/**
 * Compares a compiled import with every curated module's pinned data. Everything here is
 * local: the bytes and tables were read from X Layer when the registry was pinned.
 */
export function findCuratedMatches(
  bytes: Hex,
  table: readonly (readonly Signal[])[],
  nIn: number,
  nOut: number,
): CuratedMatches {
  const compiled = bytes.toLowerCase();
  const sameBytes = CURATED_MODULES.filter(
    (module) => module.netlist.toLowerCase() === compiled,
  );
  const sameTable = CURATED_MODULES.filter(
    (module) =>
      !sameBytes.includes(module) &&
      module.nIn === nIn &&
      module.nOut === nOut &&
      sameRows(module.truthTable, table),
  );
  return { sameBytes, sameTable };
}

function sameRows(
  pinned: readonly (readonly Signal[])[],
  table: readonly (readonly Signal[])[],
): boolean {
  return (
    pinned.length === table.length &&
    pinned.every((row, index) => {
      const other = table[index];
      return (
        other !== undefined &&
        row.length === other.length &&
        row.every((bit, i) => bit === other[i])
      );
    })
  );
}
