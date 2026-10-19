import { type Circuit, compile } from "@gatequest/logic";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { fixtureJson, legacyFixture } from "./fixtures/load";
import { importScope, listScopes } from "./import";
import type { CvProject, ImportResult } from "./report";

/**
 * Parity with the reference importer: fixtures/expected/*.json are the outputs of
 * cv_import_check.py (the executable spec this package ports) on the same fixtures.
 * Verdicts, net counts, selected inputs, netlist bytes, NAND records with their
 * provenance, truth tables and rejection reasons must all match.
 */
const expectedSchema = z.object({
  verdict: z.enum(["ACCEPT", "REJECT", "MISMATCH"]),
  reason: z.string().optional(),
  nets: z.number().optional(),
  selected: z.object({ inputs: z.array(z.string()) }).optional(),
  nand_netlist: z
    .object({ hex: z.string(), records: z.array(z.string()) })
    .optional(),
  truth_table: z
    .array(z.object({ inputs_packed_hex: z.string(), cv: z.string() }))
    .optional(),
});

interface Comparable {
  verdict: string;
  nets: number | null;
  inputs: string[];
  hex: string | null;
  records: string[];
  rows: string[];
  unsupported: string[];
  rejection: string | null;
}

const UNSUPPORTED_PREFIX = "unsupported elements present: ";

function fromReference(file: string): Comparable {
  const expected = expectedSchema.parse(fixtureJson(`expected/${file}`));
  const reason = expected.reason ?? null;
  return {
    verdict: expected.verdict,
    nets: expected.nets ?? null,
    inputs: expected.selected?.inputs ?? [],
    hex: expected.nand_netlist?.hex ?? null,
    records: expected.nand_netlist?.records ?? [],
    rows: (expected.truth_table ?? [])
      .map((row) => `${row.inputs_packed_hex}:${row.cv}`)
      .toSorted(),
    unsupported: reason?.startsWith(UNSUPPORTED_PREFIX)
      ? reason.slice(UNSUPPORTED_PREFIX.length).split(", ")
      : [],
    rejection:
      reason === null
        ? null
        : reason.startsWith(UNSUPPORTED_PREFIX)
          ? "UNSUPPORTED_ELEMENT"
          : /outputs selected/.test(reason)
            ? "CHOOSE_OUTPUTS"
            : reason,
  };
}

function fromImporter(
  project: CvProject,
  scopeName: string,
  outputLabels: string[],
): Comparable {
  const summary = listScopes(project).find(
    (candidate) => candidate.name === scopeName,
  );
  if (summary === undefined) throw new Error(`no scope named ${scopeName}`);
  const outputs = outputLabels.map((label) => {
    const port = summary.outputs.find((candidate) => candidate.label === label);
    if (port === undefined) throw new Error(`no output labelled ${label}`);
    return port.index;
  });
  const result = importScope(project, summary.id, { outputs });
  const firstError = result.report.issues.find(
    (issue) => issue.severity === "error",
  );
  return {
    verdict: result.ok ? "ACCEPT" : "REJECT",
    nets: result.report.nets,
    inputs: result.report.inputs.map(
      (port) => `Input[${port.cvElementIndex}]:${port.label}`,
    ),
    hex: result.ok ? compiledHex(result.circuit) : null,
    records: result.ok ? recordListing(result) : [],
    rows: result.ok
      ? result.report.truthTable
          .map(
            (row) =>
              `${row.index.toString(16).padStart(2, "0")}:${row.circuitverse.join("")}`,
          )
          .toSorted()
      : [],
    unsupported: result.report.unsupported.map(
      (entry) => `${entry.type} x${entry.count}`,
    ),
    rejection: firstError?.code ?? null,
  };
}

function compiledHex(circuit: Circuit): string | null {
  const compiled = compile(circuit);
  return compiled.ok ? compiled.bytes : null;
}

/**
 * The reference's record listing, "s4=NAND(s2,s3) <- XorGate[0]/x0". The reference tags the
 * copy that drives output k as `Output[k]/out`; this importer credits it to the driving gate
 * with step "out", so the listing maps it back to compare.
 */
function recordListing(result: Extract<ImportResult, { ok: true }>): string[] {
  const { circuit, report } = result;
  const nIn = report.inputs.length;
  const nands = circuit.nodes.filter((node) => node.kind === "NAND");
  const signalOf = (nodeId: string): number => {
    const input = report.inputs.find((port) => port.nodeId === nodeId);
    if (input !== undefined) return 2 + input.index;
    return 2 + nIn + nands.findIndex((node) => node.id === nodeId);
  };
  const operand = (nodeId: string, pin: string): number => {
    const wire = circuit.wires.find(
      (candidate) => candidate.to.node === nodeId && candidate.to.pin === pin,
    );
    return wire === undefined ? -1 : signalOf(wire.from.node);
  };
  const firstFinal = nands.length - report.outputs.length;
  return nands.map((node, j) => {
    const from = report.provenance[node.id];
    const output = report.outputs[j - firstFinal];
    const tag =
      from?.step === "out" && output !== undefined
        ? `Output[${output.cvElementIndex}]/out`
        : `${from?.cvType}[${from?.cvElementIndex}]/${from?.step}`;
    return `s${2 + nIn + j}=NAND(s${operand(node.id, "a")},s${operand(node.id, "b")}) <- ${tag}`;
  });
}

const PROJECTS = {
  gates: legacyFixture("gates-circuitdata.json"),
  subCircuit: legacyFixture("subCircuit-circuitdata.json"),
  sequential: legacyFixture("sequential-circuitdata.json"),
  misc: legacyFixture("misc-circuitdata.json"),
};

interface Run {
  file: string;
  project: keyof typeof PROJECTS;
  scope: string;
  outputs: string[];
}

/** The runs recorded in fixtures/README.md, as cv_import_check.py arguments. */
const RUNS: Run[] = [
  {
    file: "gates.out1-and.json",
    project: "gates",
    scope: "Main",
    outputs: ["out1"],
  },
  {
    file: "gates.out2-or.json",
    project: "gates",
    scope: "Main",
    outputs: ["out2"],
  },
  {
    file: "gates.out3-nand.json",
    project: "gates",
    scope: "Main",
    outputs: ["out3"],
  },
  {
    file: "gates.out4-not.json",
    project: "gates",
    scope: "Main",
    outputs: ["out4"],
  },
  {
    file: "gates.out5-xnor.json",
    project: "gates",
    scope: "Main",
    outputs: ["out5"],
  },
  {
    file: "gates.out6-xor.json",
    project: "gates",
    scope: "Main",
    outputs: ["out6"],
  },
  {
    file: "gates.out7-nor.json",
    project: "gates",
    scope: "Main",
    outputs: ["out7"],
  },
  {
    file: "gates.out1-out6.json",
    project: "gates",
    scope: "Main",
    outputs: ["out1", "out6"],
  },
  {
    file: "gates.all-outputs.json",
    project: "gates",
    scope: "Main",
    outputs: [],
  },
  {
    file: "subCircuit.half-adder.json",
    project: "subCircuit",
    scope: "Half-adder",
    outputs: [],
  },
  {
    file: "subCircuit.main.json",
    project: "subCircuit",
    scope: "Main",
    outputs: [],
  },
  {
    file: "sequential.json",
    project: "sequential",
    scope: "Main",
    outputs: [],
  },
  { file: "misc.json", project: "misc", scope: "Main", outputs: [] },
];

describe("parity with cv_import_check.py", () => {
  it.each(RUNS)("matches the reference result in expected/$file", ({
    file,
    project,
    scope,
    outputs,
  }) => {
    // #given the reference importer's recorded result for this run
    const reference = fromReference(file);
    // #when this importer runs the same selection
    const ours = fromImporter(PROJECTS[project], scope, outputs);
    // #then every compared field is identical
    expect(ours).toEqual(reference);
  });
});
