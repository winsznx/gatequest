/**
 * Independent Boolean reference for the black-box suites in tests/oracle.
 *
 * It imports nothing from GateQuest, because expected values must never come
 * from the code under test. Where an implementation would naturally use bit
 * shifts (row order, packing), this file counts and concatenates strings
 * instead, so one mistake cannot hide in both places.
 */

export type Bit = 0 | 1;

const toBit = (value: boolean): Bit => (value ? 1 : 0);

export const not = (a: Bit): Bit => toBit(a === 0);
export const and = (a: Bit, b: Bit): Bit => toBit(a === 1 && b === 1);
export const or = (a: Bit, b: Bit): Bit => toBit(a === 1 || b === 1);
export const nand = (a: Bit, b: Bit): Bit => toBit(!(a === 1 && b === 1));
export const nor = (a: Bit, b: Bit): Bit => toBit(!(a === 1 || b === 1));
export const xor = (a: Bit, b: Bit): Bit => toBit(a !== b);
export const xnor = (a: Bit, b: Bit): Bit => toBit(a === b);
export const majority = (a: Bit, b: Bit, c: Bit): Bit => toBit(a + b + c >= 2);

/** [sum, carry], from arithmetic rather than the XOR/AND decomposition the fixtures use. */
export const halfAdder = (a: Bit, b: Bit): [Bit, Bit] => {
  const total = a + b;
  return [toBit(total % 2 === 1), toBit(total >= 2)];
};

/** [sum, carry out], from arithmetic. */
export const fullAdder = (a: Bit, b: Bit, carryIn: Bit): [Bit, Bit] => {
  const total = a + b + carryIn;
  return [toBit(total % 2 === 1), toBit(total >= 2)];
};

export interface BooleanFunction {
  name: string;
  nIn: number;
  nOut: number;
  /** Output bits in pin order for input bits in pin order. */
  evaluate(inputs: readonly Bit[]): Bit[];
}

/** `compute` reads inputs through an accessor that rejects out-of-range pins. */
export function defineFunction(
  name: string,
  nIn: number,
  nOut: number,
  compute: (input: (index: number) => Bit) => Bit[],
): BooleanFunction {
  return {
    name,
    nIn,
    nOut,
    evaluate(inputs) {
      if (inputs.length !== nIn) {
        throw new RangeError(
          `${name} takes ${nIn} inputs, got ${inputs.length}`,
        );
      }
      const outputs = compute((index) => {
        const value = inputs[index];
        if (value === undefined) {
          throw new RangeError(`${name} has no input ${index}`);
        }
        return value;
      });
      if (outputs.length !== nOut) {
        throw new RangeError(
          `${name} must produce ${nOut} outputs, produced ${outputs.length}`,
        );
      }
      return outputs;
    },
  };
}

export const ORACLE = {
  NOT: defineFunction("NOT", 1, 1, (x) => [not(x(0))]),
  NAND: defineFunction("NAND", 2, 1, (x) => [nand(x(0), x(1))]),
  AND: defineFunction("AND", 2, 1, (x) => [and(x(0), x(1))]),
  OR: defineFunction("OR", 2, 1, (x) => [or(x(0), x(1))]),
  NOR: defineFunction("NOR", 2, 1, (x) => [nor(x(0), x(1))]),
  XOR: defineFunction("XOR", 2, 1, (x) => [xor(x(0), x(1))]),
  XNOR: defineFunction("XNOR", 2, 1, (x) => [xnor(x(0), x(1))]),
  HALF_ADDER: defineFunction("HALF_ADDER", 2, 2, (x) => halfAdder(x(0), x(1))),
  FULL_ADDER: defineFunction("FULL_ADDER", 3, 2, (x) =>
    fullAdder(x(0), x(1), x(2)),
  ),
  MAJORITY: defineFunction("MAJORITY", 3, 1, (x) => [
    majority(x(0), x(1), x(2)),
  ]),
} satisfies Record<string, BooleanFunction>;

/** Number of ones among `nIn` inputs, as `nOut` bits, least significant first. */
export function popcount(nIn: number, nOut: number): BooleanFunction {
  return defineFunction(`POPCOUNT${nIn}`, nIn, nOut, (x) => {
    let ones = 0;
    for (let i = 0; i < nIn; i++) ones += x(i);
    return integerToBits(ones, nOut);
  });
}

/**
 * Every input row for `n` inputs in TAP-02 §5 order: row r has input i equal
 * to bit i of r, so input 0 is the least significant bit. Built by
 * ripple-carry counting from input 0 instead of shifting and masking.
 */
export function enumerateRows(n: number): Bit[][] {
  if (!Number.isInteger(n) || n < 0 || n > 16) {
    throw new RangeError(`enumerateRows takes 0..16 inputs, got ${n}`);
  }
  const rows: Bit[][] = [];
  const counter = Array.from({ length: n }, (): Bit => 0);
  for (let row = 0; row < 2 ** n; row++) {
    rows.push([...counter]);
    for (let i = 0; i < n; i++) {
      if (counter[i] === 0) {
        counter[i] = 1;
        break;
      }
      counter[i] = 0;
    }
  }
  return rows;
}

/** Packed integer of a row, read from the last input down (Horner's rule). */
export function rowIndex(bits: readonly Bit[]): number {
  return bits.reduceRight<number>((value, bit) => value * 2 + bit, 0);
}

/** `width` bits of a non-negative integer, least significant first, by halving. */
export function integerToBits(value: number, width: number): Bit[] {
  const bits: Bit[] = [];
  let rest = value;
  for (let i = 0; i < width; i++) {
    bits.push(rest % 2 === 1 ? 1 : 0);
    rest = Math.floor(rest / 2);
  }
  if (rest !== 0) {
    throw new RangeError(`${value} does not fit in ${width} bits`);
  }
  return bits;
}

/** TAP-02 §5 packing through binary strings: byte k holds bits 8k..8k+7, bit 8k lowest. */
export function packLsbFirst(bits: readonly Bit[]): `0x${string}` {
  let body = "";
  for (let start = 0; start < bits.length; start += 8) {
    const msbFirst = bits
      .slice(start, start + 8)
      .reverse()
      .join("")
      .padStart(8, "0");
    body += Number.parseInt(msbFirst, 2).toString(16).padStart(2, "0");
  }
  return `0x${body}`;
}

/** Reads `n` bits like the contracts do: missing bytes are zero, extra bytes and bits are ignored. */
export function unpackLsbFirst(hex: string, n: number): Bit[] {
  const body = hex.startsWith("0x") ? hex.slice(2) : hex;
  const bits: Bit[] = [];
  for (let i = 0; i < n; i++) {
    const byteText = body.slice(
      2 * Math.floor(i / 8),
      2 * Math.floor(i / 8) + 2,
    );
    if (byteText.length < 2) {
      bits.push(0);
      continue;
    }
    const msbFirst = Number.parseInt(byteText, 16).toString(2).padStart(8, "0");
    bits.push(msbFirst[7 - (i % 8)] === "1" ? 1 : 0);
  }
  return bits;
}

/** expected[packedIndex] = outputs: the shape checkMission and tapeout.truthTable use. */
export function tabulate(fn: BooleanFunction): Bit[][] {
  return enumerateRows(fn.nIn).map((row) => fn.evaluate(row));
}

/** Index of the first row whose outputs differ, or null when the tables agree. */
export function firstDifference(
  left: readonly (readonly Bit[])[],
  right: readonly (readonly Bit[])[],
): number | null {
  if (left.length !== right.length) {
    throw new RangeError(`tables have ${left.length} and ${right.length} rows`);
  }
  const index = left.findIndex(
    (row, i) => row.join("") !== (right[i] ?? []).join(""),
  );
  return index === -1 ? null : index;
}

/** "A=1 B=0 (0x01)" style label for failure messages. */
export function formatRow(
  bits: readonly Bit[],
  names?: readonly string[],
): string {
  const pins = bits.map((bit, i) => `${names?.[i] ?? `in${i}`}=${bit}`);
  return `${pins.join(" ")} (${packLsbFirst(bits)})`;
}
