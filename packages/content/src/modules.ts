import {
  CIRCUIT_LIMITS,
  MAX_MODULE_PINS,
  type ModuleBinding,
} from "@gatequest/logic";
import {
  type CircuitRef,
  decodeNetlist,
  type ResolvedCircuit,
} from "@gatequest/tapeout";
import { z } from "zod";
import { deepFreeze } from "./freeze";
import { hexToBytes, isHexBytes } from "./hex";
import generated from "./modules.generated.json" with { type: "json" };
import type {
  CuratedModule,
  CuratedModuleFunction,
  CuratedRegistry,
} from "./types";

const X_LAYER_CHAIN_ID = 196;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;
const DECIMAL_ID = /^[1-9][0-9]*$/;
const KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Processor names are free text chosen by their creators; anything longer is not a name. */
const MAX_CPU_NAME = 100;

const TWO_INPUT_FUNCTIONS: readonly CuratedModuleFunction[] = [
  "AND",
  "OR",
  "XOR",
  "NAND",
  "NOR",
  "XNOR",
];

const address = z
  .templateLiteral(["0x", z.string()])
  .refine((value) => ADDRESS.test(value), "Expected a 20-byte hex address.");
const hash = z
  .templateLiteral(["0x", z.string()])
  .refine((value) => HASH.test(value), "Expected a 32-byte hex hash.");
const hexBytes = z
  .templateLiteral(["0x", z.string()])
  .refine(isHexBytes, "Expected 0x-prefixed hex with whole bytes.");
const circuitId = z
  .string()
  .refine(
    (id) => DECIMAL_ID.test(id) && BigInt(id) < 2n ** 64n,
    "Expected a decimal u64 circuit id.",
  );
const blockNumber = z.number().int().positive();
const isoDate = z.string().regex(ISO_DATE, "Expected a YYYY-MM-DD date.");
const bit = z.literal([0, 1]);

const curatedModuleSchema = z
  .strictObject({
    key: z.string().regex(KEY, "Expected a kebab-case key."),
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
    cpuName: z
      .string()
      .min(1)
      .max(MAX_CPU_NAME)
      .refine(
        (name) => !hasControlCharacter(name),
        "Processor names must not contain control characters.",
      ),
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

/** The shape of src/modules.generated.json, with every cross-reference checked. */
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

function loadRegistry(raw: unknown): CuratedRegistry {
  const result = curatedRegistrySchema.safeParse(raw);
  if (!result.success) {
    throw new Error(
      `src/modules.generated.json does not match the curated registry schema. Pin it again with "pnpm --filter @gatequest/content pin".\n${z.prettifyError(result.error)}`,
    );
  }
  return deepFreeze(result.data);
}

function chainKey(cpu: string, id: string): string {
  return `${cpu.toLowerCase()}#${id}`;
}

function hasControlCharacter(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** The pinned registry, validated when this module loads. Frozen. */
export const CURATED_REGISTRY: CuratedRegistry = loadRegistry(generated);

export const CURATED_MODULES: readonly CuratedModule[] =
  CURATED_REGISTRY.modules;

const byKey = new Map(CURATED_MODULES.map((module) => [module.key, module]));
const byChainKey = new Map(
  CURATED_MODULES.map((module) => [
    chainKey(module.cpu, module.circuitId),
    module,
  ]),
);
const resolvedCache = new Map<string, ResolvedCircuit>();

/** The curated module with this key. Keys are fixed at build time, so an unknown key throws. */
export function getModule(key: string): CuratedModule {
  const module = byKey.get(key);
  if (module === undefined) {
    throw new RangeError(
      `There is no curated module "${key}". Known keys: ${[...byKey.keys()].join(", ")}.`,
    );
  }
  return module;
}

/** A logic ModuleBinding for the editor, with its own copies of the names and truth table. */
export function toModuleBinding(module: CuratedModule): ModuleBinding {
  return {
    chainId: module.chainId,
    cpu: module.cpu,
    circuitId: module.circuitId,
    nIn: module.nIn,
    nOut: module.nOut,
    label: module.label,
    inputNames: [...module.inputNames],
    outputNames: [...module.outputNames],
    truthTable: module.truthTable.map((row) => [...row]),
  };
}

/**
 * A tapeout CircuitResolver over the pinned netlists: resolves a REF target when it is a curated
 * module, so drafts and REF parents can be checked and evaluated without a chain read.
 */
export function resolveCuratedCircuit(
  ref: CircuitRef,
): ResolvedCircuit | undefined {
  const key = chainKey(ref.cpu, ref.id.toString());
  const cached = resolvedCache.get(key);
  if (cached !== undefined) return cached;
  const module = byChainKey.get(key);
  if (module === undefined) return undefined;
  const circuit = deepFreeze({
    nIn: module.nIn,
    nOut: module.nOut,
    nState: module.nState,
    elements: decodeNetlist(hexToBytes(module.netlist), module.nIn),
  });
  resolvedCache.set(key, circuit);
  return circuit;
}
