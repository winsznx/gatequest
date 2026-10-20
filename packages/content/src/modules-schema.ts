import { CIRCUIT_LIMITS, MAX_MODULE_PINS } from "@gatequest/logic";
import { z } from "zod";
import { chainKey } from "./chain-key";
import {
  address,
  bit,
  blockNumber,
  chainName,
  circuitId,
  hash,
  hexBytes,
  isoDate,
  kebabKey,
  X_LAYER_CHAIN_ID,
} from "./schema-fields";
import type { CuratedModuleFunction, CuratedRegistry } from "./types";

const TWO_INPUT_FUNCTIONS: readonly CuratedModuleFunction[] = [
  "AND",
  "OR",
  "XOR",
  "NAND",
  "NOR",
  "XNOR",
];

const curatedModuleSchema = z
  .strictObject({
    key: kebabKey,
    label: z.string().trim().min(1),
    function: z.enum([
      "AND",
      "OR",
      "XOR",
      "NAND",
      "NOR",
      "XNOR",
      "NOT",
      "HALF_ADDER",
      "COMPOSED",
      "OTHER",
    ]),
    category: z.enum(["two-input", "composed", "community"]),
    chainId: z.literal(X_LAYER_CHAIN_ID),
    cpu: address,
    cpuIndex: z.number().int().nonnegative(),
    cpuName: chainName,
    circuitId,
    nIn: z.number().int().min(0).max(CIRCUIT_LIMITS.moduleInputs),
    nOut: z.number().int().min(1).max(MAX_MODULE_PINS),
    nState: z.literal(0),
    gateCount: z.number().int().positive(),
    inputNames: z.array(z.string().trim().min(1)),
    outputNames: z.array(z.string().trim().min(1)),
    truthTable: z.array(z.array(bit)),
    netlist: hexBytes,
    author: z
      .strictObject({ address, tapeoutBlock: blockNumber, tapeoutTx: hash })
      .nullable(),
    currentOwner: address,
    pinnedAtBlock: blockNumber,
    pinnedOn: isoDate,
    refs: z.array(z.strictObject({ cpu: address, circuitId })),
  })
  .superRefine((module, ctx) => {
    const problem = (message: string, path: PropertyKey[]): void => {
      ctx.addIssue({ code: "custom", message, path });
    };
    if (module.inputNames.length !== module.nIn) {
      problem(
        `Has ${module.inputNames.length} input names for ${module.nIn} inputs.`,
        ["inputNames"],
      );
    }
    if (module.outputNames.length !== module.nOut) {
      problem(
        `Has ${module.outputNames.length} output names for ${module.nOut} outputs.`,
        ["outputNames"],
      );
    }
    if (module.truthTable.length !== 2 ** module.nIn) {
      problem(
        `Has ${module.truthTable.length} truth table rows, but ${module.nIn} inputs need ${2 ** module.nIn}.`,
        ["truthTable"],
      );
    }
    module.truthTable.forEach((row, index) => {
      if (row.length !== module.nOut) {
        problem(
          `Row ${index} has ${row.length} bits for ${module.nOut} outputs.`,
          ["truthTable", index],
        );
      }
    });
    if (
      module.category === "two-input" &&
      (module.nIn !== 2 ||
        module.nOut !== 1 ||
        !TWO_INPUT_FUNCTIONS.includes(module.function))
    ) {
      problem("Two-input modules are two-input, one-output gates.", [
        "category",
      ]);
    }
    if (
      (module.category === "composed" || module.function === "COMPOSED") &&
      module.refs.length === 0
    ) {
      problem("A composed module must REF at least one circuit.", ["refs"]);
    }
    if (
      module.author !== null &&
      module.author.tapeoutBlock > module.pinnedAtBlock
    ) {
      problem("The tapeout block comes after the pinned block.", [
        "author",
        "tapeoutBlock",
      ]);
    }
  });

/**
 * The shape of src/modules.generated.json, with every cross-reference checked. The app does not
 * parse with it; modules.test.ts holds the committed file to it, and pin-modules.mjs checks a
 * registry with it before writing one.
 */
export const curatedRegistrySchema: z.ZodType<CuratedRegistry> = z
  .strictObject({
    format: z.literal("gatequest-curated-modules/1"),
    generatedBy: z.string().min(1),
    statement: z.string().min(1),
    chainId: z.literal(X_LAYER_CHAIN_ID),
    rpcUrls: z.array(z.url()).min(1),
    pinnedAtBlock: blockNumber,
    pinnedBlockHash: hash,
    pinnedOn: isoDate,
    evidence: z.string().min(1),
    modules: z.array(curatedModuleSchema).min(1),
  })
  .superRefine((registry, ctx) => {
    const keys = new Set<string>();
    const identities = new Set<string>();
    registry.modules.forEach((module, index) => {
      const problem = (message: string, field: string): void => {
        ctx.addIssue({
          code: "custom",
          message,
          path: ["modules", index, field],
        });
      };
      if (keys.has(module.key))
        problem(`Duplicate key "${module.key}".`, "key");
      keys.add(module.key);
      const identity = chainKey(module.cpu, module.circuitId);
      if (identities.has(identity)) {
        problem(`${module.cpu} #${module.circuitId} is curated twice.`, "cpu");
      }
      identities.add(identity);
      if (
        module.pinnedAtBlock !== registry.pinnedAtBlock ||
        module.pinnedOn !== registry.pinnedOn
      ) {
        problem(
          "Every module is pinned at the registry's block.",
          "pinnedAtBlock",
        );
      }
    });
    registry.modules.forEach((module, index) => {
      module.refs.forEach((ref, refIndex) => {
        if (!identities.has(chainKey(ref.cpu, ref.circuitId))) {
          ctx.addIssue({
            code: "custom",
            message: `REF target ${ref.cpu} #${ref.circuitId} is not curated, so ${module.key} cannot be checked locally.`,
            path: ["modules", index, "refs", refIndex],
          });
        }
      });
    });
  });
