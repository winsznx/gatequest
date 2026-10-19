import { describe, expect, it } from "vitest";
import { evaluateCombinational } from "./evaluate";
import { hex, TAP02_VECTORS, vectorNetlist } from "./fixtures/tap02-vectors";
import { bitsToIndex, indexToBits, packBits, unpackBits } from "./packing";
import type { Bit } from "./types";

describe("packBits", () => {
  it.each([
    { bits: [1, 0], packed: "0x01" },
    { bits: [0, 1], packed: "0x02" },
    { bits: [1, 1], packed: "0x03" },
    { bits: [1, 0, 0, 0, 0, 0, 0, 0, 1], packed: "0x0101" },
    { bits: [0, 0, 0, 0, 0, 0, 0, 0, 0, 1], packed: "0x0002" },
  ] satisfies {
    bits: Bit[];
    packed: string;
  }[])("packs $bits LSB-first as $packed", ({ bits, packed }) => {
    // #given bits where index 0 is the first input
    // #when
    const result = packBits(bits);
    // #then bit i lands in bit (i mod 8) of byte floor(i / 8)
    expect(result).toBe(packed);
  });

  it("returns exactly ceil(n / 8) bytes for every length, and 0x for no bits", () => {
    // #given vectors of 0 to 33 ones
    const lengths = Array.from({ length: 34 }, (_, n) => n);
    // #when
    const byteCounts = lengths.map(
      (n) => (packBits(Array.from({ length: n }, (): Bit => 1)).length - 2) / 2,
    );
    // #then
    expect(byteCounts).toEqual(lengths.map((n) => Math.ceil(n / 8)));
  });

  it("writes lowercase hex with the unused high bits of the last byte zero", () => {
    // #given 12 ones
    const bits: Bit[] = Array.from({ length: 12 }, () => 1);
    // #when
    const result = packBits(bits);
    // #then
    expect(result).toBe("0xff0f");
  });

  it("rejects values that are not bits", () => {
    // #given an untyped caller passing 2
    const notBits: unknown[] = [1, 2];
    // #when / #then
    expect(() => packBits(notBits as Bit[])).toThrow(RangeError);
  });
});

describe("unpackBits", () => {
  it("inverts packBits", () => {
    // #given
    const bits: Bit[] = [1, 0, 1, 1, 0, 0, 1, 0, 1, 1];
    // #when
    const result = unpackBits(packBits(bits), bits.length);
    // #then
    expect(result).toEqual(bits);
  });

  it.each([
    { data: "0x", n: 3, bits: [0, 0, 0] },
    { data: "0x01", n: 10, bits: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
    { data: "0xff", n: 2, bits: [1, 1] },
    { data: "0x03aa", n: 2, bits: [1, 1] },
  ] satisfies {
    data: `0x${string}`;
    n: number;
    bits: Bit[];
  }[])("reads $data as $n bits leniently, like the contracts", ({
    data,
    n,
    bits,
  }) => {
    // #given a byte string that is short, padded or too long
    // #when
    const result = unpackBits(data, n);
    // #then missing bytes read as 0 and extra bytes or bits are ignored
    expect(result).toEqual(bits);
  });

  it("accepts a Uint8Array", () => {
    // #given
    const bytes = new Uint8Array([0x02]);
    // #when
    const result = unpackBits(bytes, 2);
    // #then
    expect(result).toEqual([0, 1]);
  });

  it.each(["0x0", "0xzz", "03"])("rejects malformed hex %s", (data) => {
    // #given a string that is not whole 0x-prefixed bytes
    const malformed: string = data;
    // #when / #then
    expect(() => unpackBits(malformed as `0x${string}`, 1)).toThrow(TypeError);
  });

  it.each([-1, 1.5, 2 ** 24 + 1])("rejects the bit count %d", (n) => {
    // #given / #when / #then
    expect(() => unpackBits("0x00", n)).toThrow(RangeError);
  });
});

describe("indexToBits and bitsToIndex", () => {
  it.each([
    { index: 0, n: 0, bits: [] },
    { index: 1, n: 2, bits: [1, 0] },
    { index: 2, n: 2, bits: [0, 1] },
    { index: 6, n: 3, bits: [0, 1, 1] },
  ] satisfies {
    index: number;
    n: number;
    bits: Bit[];
  }[])("row $index of $n inputs is $bits", ({ index, n, bits }) => {
    // #given a truth-table row index
    // #when
    const result = indexToBits(index, n);
    // #then input i is bit i of the index, so A=1,B=0 is row 1
    expect(result).toEqual(bits);
  });

  it("round-trip every 10-bit row, and the row index equals the packed input read as an integer", () => {
    // #given every row of a 10-input table
    const rows = Array.from({ length: 2 ** 10 }, (_, index) => index);
    // #when
    const roundTrips = rows.map((index) => {
      const bits = indexToBits(index, 10);
      const packedAsInteger = unpackBits(packBits(bits), 16).reduce<number>(
        (sum, bit, i) => sum + bit * 2 ** i,
        0,
      );
      return { index: bitsToIndex(bits), packedAsInteger };
    });
    // #then
    expect(roundTrips).toEqual(
      rows.map((index) => ({ index, packedAsInteger: index })),
    );
  });

  it.each([
    { index: 4, n: 2 },
    { index: -1, n: 2 },
    { index: 1.5, n: 2 },
    { index: 0, n: 54 },
  ])("indexToBits rejects index $index with $n bits", ({ index, n }) => {
    // #given / #when / #then
    expect(() => indexToBits(index, n)).toThrow(RangeError);
  });
});

describe("TAP-02 packing edge cases", () => {
  const { circuit, cases } = TAP02_VECTORS.packingEdgeCases;
  const vector = TAP02_VECTORS.valid.find(
    (candidate) => candidate.name === circuit,
  );
  if (!vector) throw new Error(`the vectors have no circuit named ${circuit}`);
  const netlist = vectorNetlist(vector);

  it.each(cases)("$case: eval(0x$inputs) returns 0x$outputs", ({
    inputs,
    outputs,
  }) => {
    // #given input bytes that may be padded, short or too long
    const bits = unpackBits(hex(inputs), netlist.nIn);
    // #when
    const result = evaluateCombinational(netlist, bits, () => undefined);
    // #then the outputs match what the contracts return
    expect(packBits(result)).toBe(hex(outputs));
  });
});
