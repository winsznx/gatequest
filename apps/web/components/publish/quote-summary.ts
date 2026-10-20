import { CURATED_MODULES, type CuratedModule } from "@gatequest/content";
import {
  type Address,
  type Hex,
  netlistDigest,
  type TapeoutQuote,
} from "@gatequest/tapeout";
import { hexToBytes } from "viem";
import { truncateMiddle } from "../ui/format-hex";

/** A circuit the quoted netlist uses through REF, as the review lists it. */
export interface RefChild {
  cpu: Address;
  id: bigint;
  /** "AND #1 on GateSmith" for a curated module, "Circuit #7 on 0x839b…574e" otherwise. */
  name: string;
  /** How many REF records point at it. */
  uses: number;
  /** Who taped it out, from the TapedOut log the curated registry pins; null when not pinned. */
  author: Address | null;
}

function curatedKey(cpu: string, id: bigint | string): string {
  return `${cpu.toLowerCase()}#${id}`;
}

const CURATED: ReadonlyMap<string, CuratedModule> = new Map(
  CURATED_MODULES.map((module) => [
    curatedKey(module.cpu, module.circuitId),
    module,
  ]),
);

/** The curated module at (cpu, id), if there is one. */
export function curatedAt(cpu: Address, id: bigint): CuratedModule | undefined {
  return CURATED.get(curatedKey(cpu, id));
}

/** Each distinct circuit the quote's netlist REFs, in order of first use. */
export function refChildren(quote: TapeoutQuote): RefChild[] {
  return quote.children.map(({ ref }) => {
    const module = curatedAt(ref.cpu, ref.id);
    return {
      cpu: ref.cpu,
      id: ref.id,
      name: module
        ? `${module.label} #${module.circuitId} on ${module.cpuName}`
        : `Circuit #${ref.id} on ${truncateMiddle(ref.cpu)}`,
      uses: quote.netlist.elements.filter(
        (element) =>
          element.op === "REF" &&
          element.id === ref.id &&
          element.cpu.toLowerCase() === ref.cpu.toLowerCase(),
      ).length,
      author: module?.author?.address ?? null,
    };
  });
}

/** The bytes the transaction carries: their length and keccak256. */
export function netlistFacts(quote: TapeoutQuote): {
  bytes: Hex;
  byteLength: number;
  digest: Hex;
} {
  const bytes = hexToBytes(quote.bytes);
  return {
    bytes: quote.bytes,
    byteLength: bytes.length,
    digest: netlistDigest(bytes),
  };
}

/**
 * What a tape-out burns from the wallet, one transistor per top-level NAND or LATCH: "2 NAND
 * transistors", "1 NAND and 1 LATCH transistors", or null when it burns none, as a REF-only parent
 * does.
 */
export function burnedTransistors(quote: TapeoutQuote): string | null {
  const { nand, latch } = quote.transistors.needed;
  const kinds = [
    nand > 0n ? `${nand} NAND` : null,
    latch > 0n ? `${latch} LATCH` : null,
  ].filter((part) => part !== null);
  if (kinds.length === 0) return null;
  return `${kinds.join(" and ")} transistor${nand + latch === 1n ? "" : "s"}`;
}

/** "once", "twice", "3 times". */
export function timesUsed(uses: number): string {
  if (uses === 1) return "once";
  if (uses === 2) return "twice";
  return `${uses} times`;
}
