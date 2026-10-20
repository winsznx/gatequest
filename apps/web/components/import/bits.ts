import { type Hex, indexToBits, packBits } from "@gatequest/tapeout";

/** The packed input of a truth-table row, LSB-first as the processor receives it. */
export function packedRow(index: number, width: number): Hex {
  return packBits(indexToBits(index, width));
}
