import type { Address } from "@gatequest/tapeout";
import { getAddress, isAddress } from "viem";

/**
 * Parsing and links for a circuit's chain identity, (processor, circuit id). The /modules form and
 * the /m/[cpu]/[id] route share these rules, so a link the form builds always opens.
 */

export type ParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

const HEX_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const DIGITS = /^\d+$/;
/** eval and circuitInfo take a uint256 id; nothing larger can even be asked for. */
const MAX_CIRCUIT_ID = 2n ** 256n - 1n;

/** A processor (circuits contract) address, returned checksummed. */
export function parseProcessorAddress(input: string): ParseResult<Address> {
  const value = input.trim();
  if (value === "") {
    return { ok: false, error: "Enter the processor's address." };
  }
  if (!HEX_ADDRESS.test(value)) {
    return {
      ok: false,
      error: "A processor address is 0x followed by 40 hex characters.",
    };
  }
  if (!isAddress(value)) {
    return {
      ok: false,
      error:
        "The capital letters in this address don't match its checksum, so a character is probably wrong. Copy the address again from where you found it.",
    };
  }
  return { ok: true, value: getAddress(value) };
}

/** A circuit id: a whole number from 1. A leading "#" is accepted, as ids are written "#37". */
export function parseCircuitId(input: string): ParseResult<bigint> {
  const value = input.trim().replace(/^#/, "");
  if (value === "") {
    return { ok: false, error: "Enter the circuit id." };
  }
  if (!DIGITS.test(value)) {
    return {
      ok: false,
      error: "A circuit id is a whole number, such as 1 or 37.",
    };
  }
  const id = BigInt(value);
  if (id < 1n) {
    return { ok: false, error: "Circuit ids start at 1." };
  }
  if (id > MAX_CIRCUIT_ID) {
    return { ok: false, error: "That number is too large to be a circuit id." };
  }
  return { ok: true, value: id };
}

/** The live page of a circuit. */
export function circuitPath(cpu: Address, id: bigint | string): string {
  return `/m/${cpu}/${id}`;
}

/** Case-insensitive identity of a circuit, for lookups across sources that spell addresses differently. */
export function circuitKey(cpu: string, id: bigint | string): string {
  return `${cpu.toLowerCase()}#${id}`;
}

/**
 * The loading gate with this circuit in its logic bay. A curated module is named by its key,
 * any other circuit by its chain identity.
 */
export function loadingGateHref(
  target: { moduleKey: string } | { cpu: Address; id: bigint | string },
): string {
  const query =
    "moduleKey" in target
      ? new URLSearchParams({ module: target.moduleKey })
      : new URLSearchParams({ cpu: target.cpu, id: String(target.id) });
  return `/bench?${query.toString()}`;
}
