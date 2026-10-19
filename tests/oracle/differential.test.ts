/**
 * Differential tests: the semantic graph (logic.evaluate), the compiled TAP-02
 * netlist run by tapeout.evaluateCombinational, and two references written here
 * (a graph interpreter and a byte-level netlist interpreter) must agree on every
 * input row, for the fixtures and for seeded random NAND-only circuits.
 *
 * ORACLE_SEED and ORACLE_CASES override the random run, e.g.
 * `ORACLE_SEED=7 ORACLE_CASES=5000 pnpm vitest run tests/oracle/differential.test.ts`.
 */
import { describe, expect, it } from "vitest";
import type { Bit } from "./boolean-oracle";
import { enumerateRows, formatRow } from "./boolean-oracle";
import { FIXTURES, type FixtureChild, resolverFor } from "./fixtures";
import { analyzeOutputs, interpretCircuit } from "./graph-interpreter";
import { bytesToHex, hexToBytes } from "./hex";
import { keccak256 } from "./keccak256";
import { interpretNetlist } from "./netlist-interpreter";
import { caseSeed, createRng } from "./prng";
import {
  describeNandDag,
  generateNandDag,
  type NandDagSpec,
  nandDagToCircuit,
} from "./random-circuits";
import {
  type Circuit,
  type CircuitResolver,
  type CompiledDraft,
  compileOrThrow,
  logic,
  type Netlist,
  NO_CHILDREN,
  normalizeElements,
  tapeout,
} from "./subjects";

function envInteger(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer, got ${raw}`);
  }
  return value;
}

const SEED = envInteger("ORACLE_SEED", 20261018);
const CASES = envInteger("ORACLE_CASES", 300);
// A case costs about 2 ms of CPU, but on a saturated machine (load 200+) it has taken 100 ms of
// wall time. The budget covers that, so only a real disagreement fails these tests.
const RANDOM_TIMEOUT_MS = 60_000 + 100 * CASES;

interface Subject {
  label: string;
  circuit: Circuit;
  nIn: number;
  nOut: number;
  children: readonly FixtureChild[];
  resolve: CircuitResolver;
  /** Oracle outputs per row, when an oracle function exists for the circuit. */
  expected?: (inputs: readonly Bit[]) => Bit[];
}

function expectCodecRoundTrip(subject: Subject, compiled: CompiledDraft): void {
  // #given
  const bytes = hexToBytes(compiled.bytes);

  // #when
  const decoded = tapeout.decodeNetlist(bytes, subject.nIn);
  const reencoded = tapeout.encodeNetlist(decoded);

  // #then
  expect(
    { nIn: compiled.netlist.nIn, nOut: compiled.netlist.nOut },
    `${subject.label}: compiled pin counts`,
  ).toEqual({ nIn: subject.nIn, nOut: subject.nOut });
  expect(
    normalizeElements(decoded),
    `${subject.label}: decodeNetlist(bytes) vs compiled.netlist`,
  ).toEqual(normalizeElements(compiled.netlist.elements));
  expect(
    bytesToHex(reencoded),
    `${subject.label}: encodeNetlist(decodeNetlist(bytes))`,
  ).toBe(bytesToHex(bytes));
  expect(
    tapeout.checkNetlist(compiled.netlist, subject.resolve),
    `${subject.label}: checkNetlist`,
  ).toEqual([]);
  expect(
    compiled.digest.toLowerCase(),
    `${subject.label}: digest is keccak256(bytes)`,
  ).toBe(keccak256(bytes));
  expect(
    tapeout.netlistDigest(bytes).toLowerCase(),
    `${subject.label}: netlistDigest`,
  ).toBe(keccak256(bytes));
}

function expectEvaluatorsAgree(
  subject: Subject,
  compiled: CompiledDraft,
): void {
  const bytes = hexToBytes(compiled.bytes);
  const onChain: Netlist = {
    nIn: subject.nIn,
    nOut: subject.nOut,
    elements: tapeout.decodeNetlist(bytes, subject.nIn),
  };
  const table = logic.truthTable(subject.circuit);
  enumerateRows(subject.nIn).forEach((inputs, index) => {
    // #given
    const where = `${subject.label}, row ${index} ${formatRow(inputs)}`;
    const reference = interpretCircuit(subject.circuit, inputs);
    if (subject.expected) {
      expect(
        reference.outputs,
        `${where}: reference graph interpreter vs oracle`,
      ).toEqual(subject.expected(inputs));
    }

    // #when
    const semantic = logic.evaluate(subject.circuit, inputs);
    const netlist = tapeout.evaluateCombinational(
      onChain,
      inputs,
      subject.resolve,
    );
    const byBytes = interpretNetlist(bytes, subject, inputs, subject.children);

    // #then
    expect(semantic.outputs, `${where}: logic.evaluate`).toEqual(
      reference.outputs,
    );
    expect(table[index]?.outputs, `${where}: logic.truthTable`).toEqual(
      reference.outputs,
    );
    expect(
      netlist,
      `${where}: tapeout.evaluateCombinational(decodeNetlist(compiled.bytes))`,
    ).toEqual(reference.outputs);
    expect(
      byBytes.outputs,
      `${where}: last nOut signals of the compiled bytes`,
    ).toEqual(reference.outputs);
    for (const [pin, value] of reference.pins) {
      expect(semantic.pins[pin], `${where}: logic.evaluate pin ${pin}`).toBe(
        value,
      );
    }
  });
  expect(
    logic.verifyCompiled(subject.circuit, compiled, subject.resolve),
    `${subject.label}: logic.verifyCompiled`,
  ).toEqual({ equivalent: true, mismatchedRows: [], unresolved: [] });
}

function expectPublishedLayout(
  subject: Subject,
  compiled: CompiledDraft,
): void {
  // #given
  const layout = analyzeOutputs(subject.circuit);
  const elements = compiled.netlist.elements;
  const refElements = elements.filter((element) => element.op === "REF").length;
  const moduleNodesInCone = subject.circuit.nodes.filter(
    (node) => node.kind === "MODULE" && layout.cone.has(node.id),
  ).length;

  // #then
  expect(compiled.refCount, `${subject.label}: refCount`).toBe(refElements);
  expect(
    refElements,
    `${subject.label}: one REF per MODULE node in the output cone`,
  ).toBe(moduleNodesInCone);
  expect(
    compiled.bufferedOutputs,
    `${subject.label}: bufferedOutputs <= nOut`,
  ).toBeLessThanOrEqual(subject.nOut);
  expect(
    elements.length,
    `${subject.label}: the ${layout.cone.size} elements of the output cone plus a NOT-NOT pair per buffered output, and no unused gate`,
  ).toBe(layout.cone.size + 2 * compiled.bufferedOutputs);
  if (layout.kind === "unbuffered") {
    expect(
      compiled.bufferedOutputs,
      `${subject.label}: the output drivers can simply be scheduled last, so buffering wastes transistors`,
    ).toBe(0);
  }
  if (layout.kind === "buffer-required") {
    expect(
      compiled.bufferedOutputs,
      `${subject.label}: an output comes from an input or shares a driver, which only a buffer can expose`,
    ).toBeGreaterThan(0);
  }
}

function expectSignalMap(subject: Subject, compiled: CompiledDraft): void {
  const bytes = hexToBytes(compiled.bytes);
  const layout = analyzeOutputs(subject.circuit);

  for (const node of subject.circuit.nodes) {
    const signal = compiled.signalOf[`${node.id}:out`];
    if (node.kind === "INPUT" && signal !== undefined) {
      expect(
        signal,
        `${subject.label}: input ${node.name} maps to signal 2 + index`,
      ).toBe(2 + node.index);
    }
    if (layout.cone.has(node.id)) {
      const keys = Object.keys(compiled.signalOf).filter((key) =>
        key.startsWith(`${node.id}:`),
      );
      expect(
        keys.length,
        `${subject.label}: signalOf has no pin of published node ${node.id}`,
      ).toBeGreaterThan(0);
    }
  }

  for (const inputs of enumerateRows(subject.nIn)) {
    const { signals } = interpretNetlist(
      bytes,
      subject,
      inputs,
      subject.children,
    );
    const { pins } = interpretCircuit(subject.circuit, inputs);
    for (const [pin, signal] of Object.entries(compiled.signalOf)) {
      expect(
        pins.has(pin),
        `${subject.label}: signalOf names ${pin}, which is not a pin of the circuit`,
      ).toBe(true);
      expect(
        signals[signal],
        `${subject.label} ${formatRow(inputs)}: signalOf[${pin}] = ${signal} must carry that pin's value`,
      ).toBe(pins.get(pin));
    }
  }
}

describe.each(
  FIXTURES.map((fixture) => [fixture.name, fixture] as const),
)("compiled %s", (_name, fixture) => {
  const subject: Subject = {
    label: fixture.name,
    circuit: fixture.circuit,
    nIn: fixture.computes.nIn,
    nOut: fixture.computes.nOut,
    children: fixture.children,
    resolve: resolverFor(fixture),
    expected: (inputs) => fixture.computes.evaluate(inputs),
  };

  it("round-trips decode and encode byte for byte, is well-formed and hashes with Keccak-256", () => {
    expectCodecRoundTrip(
      subject,
      compileOrThrow(fixture.circuit, fixture.name),
    );
  });

  it("evaluates like the oracle through logic, tapeout and the byte-level reference", () => {
    expectEvaluatorsAgree(
      subject,
      compileOrThrow(fixture.circuit, fixture.name),
    );
  });

  it("publishes only the output cone and buffers outputs only when it must", () => {
    expectPublishedLayout(
      subject,
      compileOrThrow(fixture.circuit, fixture.name),
    );
  });

  it("maps each pin in signalOf to a signal that carries that pin's value", () => {
    expectSignalMap(subject, compileOrThrow(fixture.circuit, fixture.name));
  });

  it("produces the same bytes and digest for the same draft", () => {
    // #given
    const first = compileOrThrow(fixture.circuit, fixture.name);

    // #when
    const second = compileOrThrow(
      structuredClone(fixture.circuit),
      fixture.name,
    );

    // #then
    expect({ bytes: second.bytes, digest: second.digest }).toEqual({
      bytes: first.bytes,
      digest: first.digest,
    });
  });
});

interface RandomCase {
  caseIndex: number;
  spec: NandDagSpec;
  subject: Subject;
}

function randomCases(): RandomCase[] {
  return Array.from({ length: CASES }, (_, caseIndex) => {
    const rng = createRng(caseSeed(SEED, caseIndex));
    const spec = generateNandDag(rng);
    const circuit = nandDagToCircuit(spec, rng, `random-${SEED}-${caseIndex}`);
    return {
      caseIndex,
      spec,
      subject: {
        label: `random case ${caseIndex}`,
        circuit,
        nIn: spec.nIn,
        nOut: spec.nOut,
        children: [],
        resolve: NO_CHILDREN,
      },
    };
  });
}

/** Runs every case, then fails once with the first few failures, each replayable from seed and case. */
function expectEveryCase(
  cases: readonly RandomCase[],
  check: (subject: Subject, compiled: CompiledDraft) => void,
): void {
  const failures: string[] = [];
  for (const { caseIndex, spec, subject } of cases) {
    try {
      check(subject, compileOrThrow(subject.circuit, subject.label));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      failures.push(
        `case ${caseIndex} (ORACLE_SEED=${SEED}): ${describeNandDag(spec)}\n    ${reason.split("\n").join("\n    ")}`,
      );
    }
  }
  expect(
    failures.length,
    `${failures.length} of ${cases.length} random circuits failed. First ${Math.min(failures.length, 5)}:\n${failures.slice(0, 5).join("\n")}\n`,
  ).toBe(0);
}

describe(`random NAND-only circuits (ORACLE_SEED=${SEED}, ${CASES} cases)`, () => {
  const cases = randomCases();

  it(
    "compile to well-formed netlists that round-trip through the codec byte for byte",
    { timeout: RANDOM_TIMEOUT_MS },
    () => {
      expectEveryCase(cases, expectCodecRoundTrip);
    },
  );

  it(
    "agree across logic.evaluate, tapeout.evaluateCombinational and both reference interpreters",
    { timeout: RANDOM_TIMEOUT_MS },
    () => {
      expectEveryCase(cases, expectEvaluatorsAgree);
    },
  );

  it(
    "publish only the output cone, with buffers only where outputs cannot be the last signals",
    { timeout: RANDOM_TIMEOUT_MS },
    () => {
      expectEveryCase(cases, expectPublishedLayout);
    },
  );

  it(
    "map pins to signals that carry the pins' values",
    { timeout: RANDOM_TIMEOUT_MS },
    () => {
      expectEveryCase(cases, expectSignalMap);
    },
  );

  it("compile deterministically", { timeout: RANDOM_TIMEOUT_MS }, () => {
    expectEveryCase(cases, (subject, compiled) => {
      expect(
        compileOrThrow(subject.circuit, subject.label).bytes,
        `${subject.label}: second compile`,
      ).toBe(compiled.bytes);
    });
  });
});
