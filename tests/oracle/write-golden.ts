/**
 * Builds evidence/compiler/golden-vectors.json: for every fixture, the bytes and
 * digest logic.compile produces and the truth table those bytes compute. Each
 * value is cross-checked against the Boolean oracle, the reference netlist
 * interpreter and an independent Keccak-256 before anything is written, and
 * nothing in the file is read from a chain.
 *
 * Regenerate with: WRITE_GOLDEN=1 pnpm vitest run tests/oracle/golden.test.ts
 * (the packages export TypeScript with extensionless imports, which plain
 * `node --experimental-strip-types` cannot resolve, and tsx is not installed).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { Bit } from "./boolean-oracle";
import { enumerateRows } from "./boolean-oracle";
import { FIXTURES, type OracleFixture, resolverFor } from "./fixtures";
import { bytesToHex, hexToBytes } from "./hex";
import { keccak256 } from "./keccak256";
import { interpretNetlist } from "./netlist-interpreter";
import { compileOrThrow, logic, normalizeElements, tapeout } from "./subjects";

export const GOLDEN_PATH = fileURLToPath(
  new URL("../../evidence/compiler/golden-vectors.json", import.meta.url),
);
export const GOLDEN_COMMAND =
  "WRITE_GOLDEN=1 pnpm vitest run tests/oracle/golden.test.ts";

export interface GoldenRow {
  index: number;
  inputs: Bit[];
  outputs: Bit[];
}

export interface GoldenRef {
  cpu: string;
  id: string;
  nIn: number;
  nOut: number;
  netlist: string;
  source: string;
}

export interface GoldenFixture {
  name: string;
  description: string;
  mission: string;
  passesMission: boolean;
  nIn: number;
  nOut: number;
  bytes: string;
  digest: string;
  nandElements: number;
  refElements: number;
  bufferedOutputs: number;
  refs: GoldenRef[];
  truthTable: GoldenRow[];
}

export interface GoldenVectors {
  format: "gatequest-compiler-golden/1";
  statement: string;
  generator: { command: string; script: string };
  semantics: string;
  fixtures: GoldenFixture[];
}

export class GoldenMismatchError extends Error {
  override name = "GoldenMismatchError";
}

const STATEMENT =
  "Every value here was computed locally, not read from a chain: logic.compile produced the bytes and digest, and tapeout.evaluateCombinational produced each truth table row from those bytes. Before writing, each value was checked against tests/oracle (an independent Boolean oracle, a byte-level TAP-02 interpreter and an independent Keccak-256) and against logic.truthTable. The one REF child is the netlist of X Layer OnlyTestXLayer #1, read on 2026-10-18 and pinned as test data, evaluated locally.";

const SEMANTICS =
  "TAP-02 netlists. Row index is the LSB-first packed input: input i is bit (i mod 8) of byte floor(i/8), so for nIn <= 8 the eval() input is the single byte equal to the index. Output i is bit i of the packed output. digest is keccak256(bytes).";

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    typeof item === "bigint" ? `${item}n` : item,
  );
}

function agree(what: string, actual: unknown, expected: unknown): void {
  if (canonical(actual) !== canonical(expected)) {
    throw new GoldenMismatchError(
      `${what}: got ${canonical(actual)}, expected ${canonical(expected)}`,
    );
  }
}

function goldenFixture(fixture: OracleFixture): GoldenFixture {
  const { nIn, nOut } = fixture.computes;
  const resolve = resolverFor(fixture);
  const compiled = compileOrThrow(fixture.circuit, fixture.name);
  const bytes = hexToBytes(compiled.bytes);
  const hex = bytesToHex(bytes);
  const digest = keccak256(bytes);
  const decoded = tapeout.decodeNetlist(bytes, nIn);

  agree(
    `${fixture.name}: compiled pin counts`,
    [compiled.netlist.nIn, compiled.netlist.nOut],
    [nIn, nOut],
  );
  agree(
    `${fixture.name}: decodeNetlist(bytes) vs compiled.netlist`,
    normalizeElements(decoded),
    normalizeElements(compiled.netlist.elements),
  );
  agree(
    `${fixture.name}: encodeNetlist round trip`,
    bytesToHex(tapeout.encodeNetlist(decoded)),
    hex,
  );
  agree(
    `${fixture.name}: checkNetlist`,
    tapeout.checkNetlist(compiled.netlist, resolve),
    [],
  );
  agree(
    `${fixture.name}: compiled digest`,
    compiled.digest.toLowerCase(),
    digest,
  );
  agree(
    `${fixture.name}: netlistDigest`,
    tapeout.netlistDigest(bytes).toLowerCase(),
    digest,
  );

  const semantic = logic.truthTable(fixture.circuit);
  const truthTable = enumerateRows(nIn).map((inputs, index): GoldenRow => {
    const where = `${fixture.name}, row ${index}`;
    const outputs = tapeout.evaluateCombinational(
      compiled.netlist,
      inputs,
      resolve,
    );
    agree(
      `${where}: oracle ${fixture.computes.name}`,
      outputs,
      fixture.computes.evaluate(inputs),
    );
    agree(`${where}: logic.truthTable`, semantic[index]?.outputs, outputs);
    agree(
      `${where}: reference netlist interpreter`,
      interpretNetlist(bytes, compiled.netlist, inputs, fixture.children)
        .outputs,
      outputs,
    );
    return { index, inputs, outputs };
  });

  return {
    name: fixture.name,
    description: fixture.description,
    mission: fixture.intended.name,
    passesMission: truthTable.every(
      (row) =>
        canonical(row.outputs) ===
        canonical(fixture.intended.evaluate(row.inputs)),
    ),
    nIn,
    nOut,
    bytes: hex,
    digest,
    nandElements: decoded.filter((element) => element.op === "NAND").length,
    refElements: decoded.filter((element) => element.op === "REF").length,
    bufferedOutputs: compiled.bufferedOutputs,
    refs: fixture.children.map((child) => ({
      cpu: child.cpu,
      id: child.id.toString(),
      nIn: child.nIn,
      nOut: child.nOut,
      netlist: bytesToHex(child.bytes),
      source: child.source,
    })),
    truthTable,
  };
}

export function buildGoldenVectors(): GoldenVectors {
  return {
    format: "gatequest-compiler-golden/1",
    statement: STATEMENT,
    generator: {
      command: GOLDEN_COMMAND,
      script: "tests/oracle/write-golden.ts",
    },
    semantics: SEMANTICS,
    fixtures: FIXTURES.map(goldenFixture),
  };
}

const LINE_WIDTH = 80;

function inline(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(inline).join(", ")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value);
    if (entries.length === 0) return "{}";
    return `{ ${entries.map(([key, item]) => `${JSON.stringify(key)}: ${inline(item)}`).join(", ")} }`;
  }
  return JSON.stringify(value);
}

/** Prettier-style JSON within 80 columns, so each truth-table row stays on one reviewable line. */
function render(value: unknown, indent: number, used: number): string {
  const flat = inline(value);
  if (indent + used + flat.length + 1 <= LINE_WIDTH) return flat;
  const inner = " ".repeat(indent + 2);
  const close = " ".repeat(indent);
  if (Array.isArray(value)) {
    return `[\n${value.map((item) => inner + render(item, indent + 2, 0)).join(",\n")}\n${close}]`;
  }
  if (value !== null && typeof value === "object") {
    const lines = Object.entries(value).map(([key, item]) => {
      const prefix = `${JSON.stringify(key)}: `;
      return inner + prefix + render(item, indent + 2, prefix.length);
    });
    return `{\n${lines.join(",\n")}\n${close}}`;
  }
  return flat;
}

export function renderGoldenVectors(vectors: GoldenVectors): string {
  return `${render(vectors, 0, 0)}\n`;
}

export function writeGoldenVectors(path: string = GOLDEN_PATH): GoldenVectors {
  const vectors = buildGoldenVectors();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, renderGoldenVectors(vectors));
  return vectors;
}
