/**
 * @gatequest/logic against the Boolean oracle, black-box: every expected value
 * comes from boolean-oracle.ts or the reference graph interpreter, never from
 * the code under test.
 */
import { describe, expect, it } from "vitest";
import {
  type BooleanFunction,
  defineFunction,
  enumerateRows,
  firstDifference,
  formatRow,
  ORACLE,
  or,
  tabulate,
  xor,
} from "./boolean-oracle";
import {
  AND_ALTERNATIVE,
  AND_NAND_ONLY,
  FIXTURES,
  HALF_ADDER,
  OR_THREE_NAND,
  type OracleFixture,
  WRONG_XOR,
  XNOR_FIVE_NAND,
} from "./fixtures";
import { interpretCircuit } from "./graph-interpreter";
import { logic } from "./subjects";

function inputNames(fixture: OracleFixture): string[] {
  return fixture.circuit.nodes
    .flatMap((node) => (node.kind === "INPUT" ? [node] : []))
    .sort((left, right) => left.index - right.index)
    .map((node) => node.name);
}

const byName = FIXTURES.map((fixture) => [fixture.name, fixture] as const);

describe.each(byName)("%s", (_name, fixture) => {
  const rows = enumerateRows(fixture.computes.nIn);
  const where = (index: number): string =>
    `${fixture.name}, row ${index} ${formatRow(rows[index] ?? [], inputNames(fixture))}`;

  it("logic.truthTable lists every LSB-first row with the oracle's outputs", () => {
    // #when
    const table = logic.truthTable(fixture.circuit);

    // #then
    expect(table, `${fixture.name}: number of rows`).toHaveLength(rows.length);
    table.forEach((row, index) => {
      expect(
        { index: row.index, inputs: row.inputs, outputs: row.outputs },
        where(index),
      ).toEqual({
        index,
        inputs: rows[index],
        outputs: fixture.computes.evaluate(rows[index] ?? []),
      });
    });
  });

  it("logic.evaluate drives the outputs and every pin like the reference interpreter", () => {
    rows.forEach((inputs, index) => {
      // #given
      const reference = interpretCircuit(fixture.circuit, inputs);

      // #when
      const evaluation = logic.evaluate(fixture.circuit, inputs);

      // #then
      expect(evaluation.inputs, `${where(index)}: inputs echoed`).toEqual(
        inputs,
      );
      expect(evaluation.outputs, `${where(index)}: outputs`).toEqual(
        reference.outputs,
      );
      for (const [pin, value] of reference.pins) {
        expect(evaluation.pins[pin], `${where(index)}: pin ${pin}`).toBe(value);
      }
    });
  });
});

const XOR_THEN_OR = defineFunction("XOR, OR", 2, 2, (x) => [
  xor(x(0), x(1)),
  or(x(0), x(1)),
]);

function expectMissionCheck(
  fixture: OracleFixture,
  mission: BooleanFunction,
  firstFailingByHand: number | null,
): void {
  // #given
  const expected = tabulate(mission);
  const produced = tabulate(fixture.computes);
  const label = `${fixture.name} against the ${mission.name} mission`;
  expect(
    firstDifference(produced, expected),
    `${label}: oracle vs hand analysis`,
  ).toBe(firstFailingByHand);

  // #when
  const check = logic.checkMission(fixture.circuit, expected);

  // #then
  expect(check.passed, `${label}: passed`).toBe(firstFailingByHand === null);
  expect(check.firstFailingIndex, `${label}: firstFailingIndex`).toBe(
    firstFailingByHand,
  );
  expect(check.rows, `${label}: number of rows`).toHaveLength(expected.length);
  check.rows.forEach((row, index) => {
    const outputs = produced[index] ?? [];
    const wanted = expected[index] ?? [];
    expect(
      {
        index: row.index,
        inputs: row.inputs,
        outputs: row.outputs,
        expected: row.expected,
        pass: row.pass,
      },
      `${label}, row ${index}`,
    ).toEqual({
      index,
      inputs: enumerateRows(mission.nIn)[index],
      outputs,
      expected: wanted,
      pass: outputs.join("") === wanted.join(""),
    });
  });
}

describe("logic.checkMission", () => {
  it.each([
    AND_NAND_ONLY,
    AND_ALTERNATIVE,
  ])("accepts $name for the AND mission", (fixture) => {
    expectMissionCheck(fixture, ORACLE.AND, null);
  });

  it.each(
    FIXTURES.filter((fixture) => fixture.intended === fixture.computes),
  )("accepts $name for its own mission", (fixture) => {
    expectMissionCheck(fixture, fixture.intended, null);
  });

  it("rejects the wrong XOR first on row 2 (A=0, B=1), not on row 1 as MSB-first order would", () => {
    expectMissionCheck(WRONG_XOR, WRONG_XOR.intended, 2);
  });

  it.each([
    { fixture: OR_THREE_NAND, mission: ORACLE.AND, first: 1 },
    { fixture: XNOR_FIVE_NAND, mission: ORACLE.XOR, first: 0 },
    { fixture: AND_ALTERNATIVE, mission: ORACLE.NAND, first: 0 },
    { fixture: HALF_ADDER, mission: XOR_THEN_OR, first: 1 },
  ])("reports row $first as the first failure of $fixture.name against $mission.name", ({
    fixture,
    mission,
    first,
  }) => {
    expectMissionCheck(fixture, mission, first);
  });
});
