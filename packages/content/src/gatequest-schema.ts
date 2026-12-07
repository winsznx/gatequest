import { CIRCUIT_LIMITS } from "@gatequest/logic";
import {
  checkNetlist,
  decodeNetlist,
  type Element,
  NetlistError,
} from "@gatequest/tapeout";
import { z } from "zod";
import { chainKey } from "./chain-key";
import {
  FALLBACK_SEED_HOST,
  GATEQUEST_PROCESSOR_NAME,
  GATEQUEST_PROCESSOR_SYMBOL,
} from "./gatequest";
import { hexToBytes, isHexBytes } from "./hex";
import { MISSIONS } from "./missions";
import { CURATED_MODULES, resolveCuratedCircuit } from "./modules";
import {
  address,
  bit,
  blockNumber,
  circuitId,
  hash,
  hexBytes,
  kebabKey,
} from "./schema-fields";
import type { GateQuestSeeds, SeededComposition } from "./types";

type Problem = (message: string, path: PropertyKey[]) => void;

const processorSchema = z
  .strictObject({
    cpu: address,
    transistors: address,
    cpuIndex: z.number().int().nonnegative(),
    name: z.literal(GATEQUEST_PROCESSOR_NAME),
    symbol: z.literal(GATEQUEST_PROCESSOR_SYMBOL),
    creator: address,
    createdAtBlock: blockNumber,
    createTx: hash,
    pinnedAtBlock: blockNumber,
  })
  .superRefine((processor, ctx) => {
    if (processor.createdAtBlock > processor.pinnedAtBlock) {
      ctx.addIssue({
        code: "custom",
        message: "The processor was created after the block it is pinned at.",
        path: ["createdAtBlock"],
      });
    }
    if (processor.cpu.toLowerCase() === processor.transistors.toLowerCase()) {
      ctx.addIssue({
        code: "custom",
        message: "The circuits and transistors contracts are one address.",
        path: ["transistors"],
      });
    }
  });

const compositionSchema = z
  .strictObject({
    key: z.enum(["press-interlock", "two-author-half-adder"]),
    missionId: z.enum(["loading-gate", "diverter", "press", "half-adder"]),
    cpu: address,
    circuitId,
    nIn: z.number().int().min(1).max(CIRCUIT_LIMITS.inputs),
    nOut: z.number().int().min(1).max(CIRCUIT_LIMITS.outputs),
    netlist: hexBytes,
    refs: z
      .array(
        z.strictObject({
          cpu: address,
          circuitId,
          moduleKey: kebabKey,
          author: address,
        }),
      )
      .min(1),
    author: address,
    tapeoutBlock: blockNumber,
    tapeoutTx: hash,
    truthTable: z.array(z.array(bit)),
    pinnedAtBlock: blockNumber,
  })
  .superRefine((composition, ctx) => {
    refineComposition(composition, (message, path) => {
      ctx.addIssue({ code: "custom", message, path });
    });
  });

/**
 * The shape of src/gatequest.generated.json, with every cross-reference checked: each parent sits
 * on the pinned processor (on CPU #0, FALLBACK_SEED_HOST, while none is pinned), REFs only curated modules by other authors, and serves the mission that
 * names its key. The app does not parse with it; gatequest.test.ts holds the committed file to it,
 * and pin-seeds.mjs checks the whole file with it before writing.
 */
export const gatequestSeedsSchema: z.ZodType<GateQuestSeeds> = z
  .strictObject({
    format: z.literal("gatequest-seeds/1"),
    processor: processorSchema.nullable(),
    compositions: z.array(compositionSchema),
  })
  .superRefine((seeds, ctx) => {
    const keys = new Set<string>();
    const circuits = new Set<string>();
    seeds.compositions.forEach((composition, index) => {
      const problem = (message: string, field: string): void => {
        ctx.addIssue({
          code: "custom",
          message,
          path: ["compositions", index, field],
        });
      };
      if (keys.has(composition.key)) {
        problem(`Duplicate key "${composition.key}".`, "key");
      }
      keys.add(composition.key);
      const identity = chainKey(composition.cpu, composition.circuitId);
      if (circuits.has(identity)) {
        problem(
          `${composition.cpu} #${composition.circuitId} is seeded twice.`,
          "circuitId",
        );
      }
      circuits.add(identity);
      const { processor } = seeds;
      if (processor === null) {
        if (
          composition.cpu.toLowerCase() !== FALLBACK_SEED_HOST.cpu.toLowerCase()
        ) {
          problem(
            `With no GateQuest processor pinned, a seeded parent sits on CPU #0 ${FALLBACK_SEED_HOST.cpu}, not on ${composition.cpu}.`,
            "cpu",
          );
        }
        return;
      }
      if (composition.cpu.toLowerCase() !== processor.cpu.toLowerCase()) {
        problem(
          `The parent is on ${composition.cpu}, not on the GateQuest processor ${processor.cpu}.`,
          "cpu",
        );
      }
      if (composition.tapeoutBlock < processor.createdAtBlock) {
        problem(
          "The parent was taped out before the GateQuest processor was created.",
          "tapeoutBlock",
        );
      }
    });
  });

/**
 * Everything about one parent that does not depend on the rest of the file. zod runs it even when
 * a field failed, so checks that need a well-formed field skip it; its own issue says why.
 */
function refineComposition(
  composition: SeededComposition,
  problem: Problem,
): void {
  if (composition.tapeoutBlock > composition.pinnedAtBlock) {
    problem("The tapeout block comes after the pinned block.", [
      "tapeoutBlock",
    ]);
  }
  checkMission(composition, problem);
  if (
    !isPinCount(composition.nIn, CIRCUIT_LIMITS.inputs) ||
    !isPinCount(composition.nOut, CIRCUIT_LIMITS.outputs)
  ) {
    return;
  }
  const rows = 2 ** composition.nIn;
  if (composition.truthTable.length !== rows) {
    problem(
      `Has ${composition.truthTable.length} truth table rows, but ${composition.nIn} inputs need ${rows}.`,
      ["truthTable"],
    );
  }
  composition.truthTable.forEach((row, index) => {
    if (row.length !== composition.nOut) {
      problem(
        `Row ${index} has ${row.length} bits for ${composition.nOut} outputs.`,
        ["truthTable", index],
      );
    }
  });
  const elements = decoded(composition, problem);
  if (elements !== null) checkRefs(composition, elements, problem);
}

/** The parent serves the mission that names its key, with that mission's truth table. */
function checkMission(composition: SeededComposition, problem: Problem): void {
  const mission = MISSIONS.find(
    (candidate) => candidate.seeded?.compositionKey === composition.key,
  );
  if (mission === undefined) {
    problem(`No mission seeds "${composition.key}".`, ["key"]);
    return;
  }
  if (mission.id !== composition.missionId) {
    problem(
      `"${composition.key}" is seeded for the ${mission.id} mission, not ${composition.missionId}.`,
      ["missionId"],
    );
  }
  if (
    JSON.stringify(composition.truthTable) !== JSON.stringify(mission.expected)
  ) {
    problem(
      `The truth table is not the ${mission.id} mission's expected table.`,
      ["truthTable"],
    );
  }
}

/**
 * The netlist's elements, or null: after reporting why its bytes do not decode, or when they are
 * not hex bytes at all, which the netlist field's own issue reports.
 */
function decoded(
  composition: SeededComposition,
  problem: Problem,
): Element[] | null {
  const { netlist, nIn } = composition;
  if (!isHexBytes(netlist)) return null;
  try {
    return decodeNetlist(hexToBytes(netlist), nIn);
  } catch (error) {
    if (!(error instanceof NetlistError)) throw error;
    problem(`The netlist does not decode: ${error.message}`, ["netlist"]);
    return null;
  }
}

/**
 * The netlist is REF-only and well-formed against the curated modules, and `refs` lists exactly
 * its distinct targets, each a curated module whose author is not the parent's.
 */
function checkRefs(
  composition: SeededComposition,
  elements: readonly Element[],
  problem: Problem,
): void {
  if (elements.some((element) => element.op !== "REF")) {
    problem(
      "A seeded parent is made only of REFs, but this netlist holds NAND or LATCH records.",
      ["netlist"],
    );
  }
  const targets = [
    ...new Set(
      elements.flatMap((element) =>
        element.op === "REF" ? [chainKey(element.cpu, String(element.id))] : [],
      ),
    ),
  ];
  const listed = composition.refs.map((ref) =>
    chainKey(ref.cpu, ref.circuitId),
  );
  if (JSON.stringify(listed) !== JSON.stringify(targets)) {
    problem(
      `refs lists ${listed.join(", ")}, but the netlist REFs ${targets.join(", ") || "nothing"}, in that order.`,
      ["refs"],
    );
  }
  composition.refs.forEach((ref, index) => {
    const module = CURATED_MODULES.find(
      (candidate) => candidate.key === ref.moduleKey,
    );
    if (module === undefined) {
      problem(`There is no curated module "${ref.moduleKey}".`, [
        "refs",
        index,
        "moduleKey",
      ]);
      return;
    }
    if (
      chainKey(module.cpu, module.circuitId) !==
      chainKey(ref.cpu, ref.circuitId)
    ) {
      problem(
        `${ref.moduleKey} is ${module.cpu} #${module.circuitId}, not ${ref.cpu} #${ref.circuitId}.`,
        ["refs", index, "cpu"],
      );
    }
    if (
      module.author === null ||
      module.author.address.toLowerCase() !== ref.author.toLowerCase()
    ) {
      problem(
        `The registry pins ${module.author?.address ?? "no author"} as the author of ${ref.moduleKey}, not ${ref.author}.`,
        ["refs", index, "author"],
      );
    }
    if (ref.author.toLowerCase() === composition.author.toLowerCase()) {
      problem(
        `${ref.moduleKey} has the parent's own author, so the parent does not reuse another author's work.`,
        ["refs", index, "author"],
      );
    }
  });
  const issues = checkNetlist(
    { nIn: composition.nIn, nOut: composition.nOut, elements: [...elements] },
    resolveCuratedCircuit,
  );
  for (const issue of issues) {
    problem(`TapeOut would reject this netlist: ${issue.message}`, ["netlist"]);
  }
}

function isPinCount(count: number, max: number): boolean {
  return Number.isInteger(count) && count >= 1 && count <= max;
}
