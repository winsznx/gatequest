import { toEventSelector, toFunctionSelector } from "viem";
import { describe, expect, it } from "vitest";
import circuitsJson from "../../../scripts/chain-spike/abi/circuits.json";
import factoryJson from "../../../scripts/chain-spike/abi/factory.json";
import provenanceJson from "../../../scripts/chain-spike/abi/provenance.json";
import transistorsJson from "../../../scripts/chain-spike/abi/transistors.json";
import { circuitsAbi, factoryAbi, transistorsAbi } from "./chain";

/**
 * Holds every entry of the package's ABIs to scripts/chain-spike/abi, which was built from the live
 * implementation bytecode on X Layer: the same entry must be in <contract>.json with the same
 * input and output types, mutability and indexed flags, and provenance.json must have found its
 * selector in the dispatcher or its topic in the bytecode.
 */

interface Parameter {
  type: string;
  indexed: boolean;
}

interface Entry {
  type: "function" | "event";
  name: string;
  inputs: Parameter[];
  outputs: string[];
  stateMutability: string | null;
}

interface Found {
  /** The selector or topic provenance.json computed for the signature. */
  hash: string;
  /** inDispatcher for a function, topicInBytecode for an event. */
  inBytecode: boolean;
}

const CONTRACTS = [
  { contract: "factory", ours: factoryAbi, verified: factoryJson },
  { contract: "circuits", ours: circuitsAbi, verified: circuitsJson },
  { contract: "transistors", ours: transistorsAbi, verified: transistorsJson },
] as const;

function entries(abi: unknown): Entry[] {
  if (!Array.isArray(abi)) throw new Error("an ABI is a list");
  return abi.flatMap((item: unknown): Entry[] => {
    if (!isRecord(item)) throw new Error("an ABI entry is an object");
    const { type, name } = item;
    if ((type !== "function" && type !== "event") || typeof name !== "string")
      return [];
    return [
      {
        type,
        name,
        inputs: parameters(item.inputs).map((parameter) => ({
          type: parameter.type,
          indexed: parameter.indexed === true,
        })),
        outputs:
          type === "function"
            ? parameters(item.outputs).map((parameter) => parameter.type)
            : [],
        stateMutability:
          typeof item.stateMutability === "string"
            ? item.stateMutability
            : null,
      },
    ];
  });
}

function parameters(list: unknown): { type: string; indexed?: unknown }[] {
  if (!Array.isArray(list)) throw new Error("ABI parameters are a list");
  return list.map((parameter: unknown) => {
    if (!isRecord(parameter) || typeof parameter.type !== "string")
      throw new Error("an ABI parameter has a type");
    return { type: parameter.type, indexed: parameter.indexed };
  });
}

function signature(entry: Entry): string {
  return `${entry.name}(${entry.inputs.map((input) => input.type).join(",")})`;
}

function provenance(contract: string, entry: Entry): Found | undefined {
  const contracts: unknown = provenanceJson.contracts;
  const record = isRecord(contracts) ? contracts[contract] : undefined;
  const group = isRecord(record)
    ? record[entry.type === "function" ? "functions" : "events"]
    : undefined;
  const found = isRecord(group) ? group[signature(entry)] : undefined;
  if (!isRecord(found)) return undefined;
  const hash = entry.type === "function" ? found.selector : found.topic0;
  const inBytecode =
    entry.type === "function" ? found.inDispatcher : found.topicInBytecode;
  return typeof hash === "string"
    ? { hash, inBytecode: inBytecode === true }
    : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

describe.each(CONTRACTS)("the $contract ABI", ({
  contract,
  ours,
  verified,
}) => {
  const live = entries(verified);

  it.each(
    entries(ours).map((entry) => [signature(entry), entry] as const),
  )("holds %s as the live bytecode has it", (_signature, entry) => {
    // #given the entry built from the live bytecode with the same name and inputs
    const match = live.find(
      (candidate) =>
        candidate.type === entry.type &&
        signature(candidate) === signature(entry),
    );
    // #when
    const hash =
      entry.type === "function"
        ? toFunctionSelector(signature(entry))
        : toEventSelector(signature(entry));
    // #then
    expect({
      entry,
      provenance: provenance(contract, entry),
    }).toEqual({
      entry: match,
      provenance: { hash, inBytecode: true },
    });
  });
});
