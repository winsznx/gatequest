/**
 * Sequential differential test: random NAND boards whose last input is a stored bit and whose
 * first output is its next value. logic.compileSequential closes that loop with a LATCH. A beat of
 * the compiled bytes, run by the byte-level interpreter below (which shares no code with
 * @gatequest/tapeout), must match the graph interpreter on the board for every (state, inputs)
 * row: newState is the board's first output, and the circuit outputs the stored bit.
 *
 * ORACLE_SEED and ORACLE_CASES override the random run, as in differential.test.ts.
 */
import { describe, expect, it } from "vitest";
import type { Bit } from "./boolean-oracle";
import { nand } from "./boolean-oracle";
import { interpretCircuit } from "./graph-interpreter";
import { hexToBytes } from "./hex";
import { caseSeed, createRng } from "./prng";
import { generateNandDag, nandDagToCircuit } from "./random-circuits";
import { logic } from "./subjects";

const SEED = Number(process.env.ORACLE_SEED ?? 20261207);
const CASES = Number(process.env.ORACLE_CASES ?? 200);

/**
 * One TAP-02 beat (§4) for NAND and LATCH records, straight from the bytes: a LATCH outputs its
 * state bit, every NAND reads earlier signals, and each LATCH then samples its d.
 */
function beatBytes(
  bytes: Uint8Array,
  nIn: number,
  nOut: number,
  state: readonly Bit[],
  inputs: readonly Bit[],
): { newState: Bit[]; outputs: Bit[] } {
  if (inputs.length !== nIn) throw new Error(`expected ${nIn} inputs`);
  const signals: Bit[] = [0, 1, ...inputs];
  const latchD: number[] = [];
  let offset = 0;
  const u24 = (at: number): number =>
    ((bytes[at] ?? 0) << 16) |
    ((bytes[at + 1] ?? 0) << 8) |
    (bytes[at + 2] ?? 0);
  while (offset < bytes.length) {
    const opcode = bytes[offset];
    if (opcode === 0x00) {
      const a = u24(offset + 1);
      const b = u24(offset + 4);
      const here = signals.length;
      if (a >= here || b >= here) throw new Error("NAND reads a future signal");
      signals.push(nand(signals[a] ?? 0, signals[b] ?? 0));
      offset += 7;
    } else if (opcode === 0x01) {
      latchD.push(u24(offset + 1));
      signals.push(state[latchD.length - 1] ?? 0);
      offset += 4;
    } else {
      throw new Error(`unexpected opcode ${opcode} at byte ${offset}`);
    }
  }
  return {
    newState: latchD.map((d) => {
      const value = signals[d];
      if (value === undefined) throw new Error("LATCH d out of range");
      return value;
    }),
    outputs: signals.slice(signals.length - nOut),
  };
}

const bitsOf = (index: number, n: number): Bit[] =>
  Array.from({ length: n }, (_, i) => ((index >> i) & 1) as Bit);

describe("logic.compileSequential against a byte-level LATCH beat", () => {
  it(`agrees with the graph interpreter on ${CASES} random boards`, () => {
    // #given
    const failures: string[] = [];
    let compiledCases = 0;

    // #when
    for (let caseIndex = 0; caseIndex < CASES; caseIndex++) {
      const rng = createRng(caseSeed(SEED, caseIndex));
      const spec = generateNandDag(rng);
      const circuit = nandDagToCircuit(spec, rng, `seq-${SEED}-${caseIndex}`);
      const compiled = logic.compileSequential(circuit, { stateBits: 1 });
      if (!compiled.ok) continue;
      compiledCases += 1;
      const bytes = hexToBytes(compiled.bytes);
      const nIn = spec.nIn - 1;
      for (let row = 0; row < 2 ** spec.nIn; row++) {
        const inputs = bitsOf(row, nIn);
        const state = bitsOf(row >> nIn, 1);
        const board = interpretCircuit(circuit, [...inputs, ...state]);
        const beat = beatBytes(bytes, nIn, 1, state, inputs);
        const want = `${board.outputs[0]}/${state[0]}`;
        const got = `${beat.newState[0]}/${beat.outputs[0]}`;
        if (want !== got) {
          failures.push(
            `case ${caseIndex} row ${row}: want ${want}, got ${got}`,
          );
        }
      }
    }

    // #then
    expect({
      failures: failures.slice(0, 5),
      compiledCases: compiledCases > CASES / 2,
    }).toEqual({
      failures: [],
      compiledCases: true,
    });
  });
});
