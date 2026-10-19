import { hexToBytes } from "viem";
import { decodeNetlist } from "../codec";
import { circuitStats } from "../evaluate";
import type {
  Address,
  CircuitResolver,
  Hex,
  Netlist,
  ResolvedCircuit,
} from "../types";
import raw from "./tap02-vectors.json";

/**
 * Typed view of tap02-vectors.json, for tests. Netlists in the file are 0x-prefixed hex; bit vectors
 * (inputs, outputs, state) are hex without the prefix.
 */
export interface VectorRef {
  cpu: string;
  id: number;
  nIn: number;
  nOut: number;
  netlist: string;
}

export interface ValidVector {
  name: string;
  nIn: number;
  nOut: number;
  nState: number;
  netlist: string;
  refs: VectorRef[];
  truthTable?: { inputs: string; outputs: string }[];
  beats?: {
    state: string;
    inputs: string;
    newState: string;
    outputs: string;
  }[];
}

export interface IllFormedVector {
  name: string;
  nIn: number;
  nOut: number;
  netlist: string;
  reason: string;
  refs: VectorRef[];
}

export interface Tap02Vectors {
  format: string;
  chainVerified: boolean;
  valid: ValidVector[];
  illFormed: IllFormedVector[];
  packingEdgeCases: {
    circuit: string;
    cases: { case: string; inputs: string; outputs: string }[];
  };
}

export const TAP02_VECTORS: Tap02Vectors = raw;

/** A bit vector from the file: "03" -> "0x03"; "" -> "0x". */
export function hex(unprefixed: string): Hex {
  return `0x${unprefixed}`;
}

/** A netlist from the file, which is already 0x-prefixed. */
export function netlistBytes(prefixed: string): Uint8Array {
  if (!isPrefixedHex(prefixed)) {
    throw new Error(`vector netlist "${prefixed}" is not 0x-prefixed hex`);
  }
  return hexToBytes(prefixed);
}

export function vectorNetlist(vector: {
  nIn: number;
  nOut: number;
  netlist: string;
}): Netlist {
  return {
    nIn: vector.nIn,
    nOut: vector.nOut,
    elements: decodeNetlist(netlistBytes(vector.netlist), vector.nIn),
  };
}

/** Resolves the circuits listed in a vector's `refs`, as the vectors' placeholder processors. */
export function vectorResolver(refs: readonly VectorRef[]): CircuitResolver {
  const netlists = new Map<string, Netlist>();
  for (const ref of refs) {
    netlists.set(key(ref.cpu, BigInt(ref.id)), vectorNetlist(ref));
  }
  const resolved = new Map<string, ResolvedCircuit>();
  const resolve: CircuitResolver = (target) => {
    const id = key(target.cpu, target.id);
    const cached = resolved.get(id);
    if (cached) return cached;
    const netlist = netlists.get(id);
    if (!netlist) return undefined;
    const circuit = {
      ...netlist,
      nState: circuitStats(netlist, resolve).nState,
    };
    resolved.set(id, circuit);
    return circuit;
  };
  return resolve;
}

function key(cpu: Address | string, id: bigint): string {
  return `${cpu.toLowerCase()}#${id}`;
}

function isPrefixedHex(value: string): value is Hex {
  return /^0x(?:[0-9a-fA-F]{2})*$/.test(value);
}
