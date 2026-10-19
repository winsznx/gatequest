import { bytesToHex, hexToBytes } from "viem";
import { describe, expect, it } from "vitest";
import {
  decodeNetlist,
  encodeNetlist,
  NetlistError,
  netlistDigest,
} from "./codec";
import { netlistBytes, TAP02_VECTORS } from "./fixtures/tap02-vectors";
import type { Element } from "./types";

/** circuitInfo(1) on X Layer CPU #0 (0x839bdD6f…574e) is (2, 1, 0, 4); netlist(1) returns these bytes (read 2026-10-18). */
const X_LAYER_XOR_1 =
  "0x00000002000003000000020000040000000300000400000005000006";

function decodeError(bytes: Uint8Array, nIn: number): NetlistError {
  try {
    decodeNetlist(bytes, nIn);
  } catch (error) {
    if (error instanceof NetlistError) return error;
    throw error;
  }
  throw new Error("decodeNetlist accepted bytes it should reject");
}

describe("decodeNetlist and encodeNetlist", () => {
  const netlists = [
    ...TAP02_VECTORS.valid.map((vector) => ({
      name: vector.name,
      nIn: vector.nIn,
      netlist: vector.netlist,
    })),
    ...TAP02_VECTORS.valid.flatMap((vector) =>
      vector.refs.map((ref) => ({
        name: `${vector.name} ref #${ref.id}`,
        nIn: ref.nIn,
        netlist: ref.netlist,
      })),
    ),
  ];

  it.each(netlists)("round-trips the $name netlist byte for byte", ({
    nIn,
    netlist,
  }) => {
    // #given the vector's bytes
    const bytes = netlistBytes(netlist);
    // #when
    const reencoded = encodeNetlist(decodeNetlist(bytes, nIn));
    // #then
    expect(bytesToHex(reencoded)).toBe(bytesToHex(bytes));
  });

  it("decodes the X Layer XOR #1 netlist into four NANDs", () => {
    // #given the bytes read from the chain
    const bytes = hexToBytes(X_LAYER_XOR_1);
    // #when
    const elements = decodeNetlist(bytes, 2);
    // #then
    expect(elements).toEqual([
      { op: "NAND", a: 2, b: 3 },
      { op: "NAND", a: 2, b: 4 },
      { op: "NAND", a: 3, b: 4 },
      { op: "NAND", a: 5, b: 6 },
    ]);
  });

  it("re-encodes the X Layer XOR #1 netlist to identical bytes", () => {
    // #given
    const elements = decodeNetlist(hexToBytes(X_LAYER_XOR_1), 2);
    // #when
    const bytes = encodeNetlist(elements);
    // #then
    expect(bytesToHex(bytes)).toBe(X_LAYER_XOR_1);
  });

  it("decodes REF fields: cpu, u64 id, pin counts and u24 inputs", () => {
    // #given ref_with_state: LATCH, REF to (0x…aa, 1), NAND
    const vector = TAP02_VECTORS.valid.find(
      (candidate) => candidate.name === "ref_with_state",
    );
    if (!vector) throw new Error("missing ref_with_state vector");
    // #when
    const elements = decodeNetlist(netlistBytes(vector.netlist), vector.nIn);
    // #then
    expect(elements).toEqual([
      { op: "LATCH", d: 4 },
      {
        op: "REF",
        cpu: "0x00000000000000000000000000000000000000AA",
        id: 1n,
        nIns: 1,
        nOuts: 1,
        ins: [2],
      },
      { op: "NAND", a: 3, b: 4 },
    ]);
  });

  it("round-trips large field values: u24 maximum, u64 maximum id, 255 pins", () => {
    // #given
    const elements: Element[] = [
      { op: "NAND", a: 2 ** 24 - 1, b: 0 },
      { op: "LATCH", d: 2 ** 24 - 1 },
      {
        op: "REF",
        cpu: "0x839bdD6fa7A66416A609A735e11DE5411B98574e",
        id: 2n ** 64n - 1n,
        nIns: 255,
        nOuts: 255,
        ins: Array.from({ length: 255 }, (_, i) => i),
      },
    ];
    // #when
    const decoded = decodeNetlist(encodeNetlist(elements), 0);
    // #then
    expect(decoded).toEqual(elements);
  });

  it("decodes an empty netlist to no elements", () => {
    // #given / #when / #then
    expect(decodeNetlist(new Uint8Array(), 3)).toEqual([]);
  });
});

describe("decodeNetlist rejects bytes the processor rejects", () => {
  const decodeVectors = TAP02_VECTORS.illFormed.filter((vector) =>
    /^(unknown opcode|truncated record)/.test(vector.reason),
  );

  it("covers both decode-level vectors", () => {
    // #given / #when / #then
    expect(decodeVectors.map((vector) => vector.name).sort()).toEqual([
      "truncated_record",
      "unknown_opcode",
    ]);
  });

  it.each(decodeVectors)("$name: $reason", ({ netlist, nIn, reason }) => {
    // #given the reference decoder's reason, e.g. "truncated record at byte 4"
    const expectedCode = reason.startsWith("unknown opcode")
      ? "bad opcode"
      : "truncated record";
    const expectedOffset = Number(reason.match(/at byte (\d+)/)?.[1]);
    // #when
    const error = decodeError(netlistBytes(netlist), nIn);
    // #then
    expect({
      code: error.code,
      offset: error.offset,
      message: error.message,
    }).toEqual({
      code: expectedCode,
      offset: expectedOffset,
      message: reason,
    });
  });

  it.each([
    { name: "REF header cut short", bytes: `02${"00".repeat(10)}`, offset: 1 },
    {
      name: "REF inputs cut mid-index",
      bytes: `02${"00".repeat(19)}aa${"00".repeat(7)}0102010000020000`,
      offset: 34,
    },
    {
      name: "REF claiming 255 inputs with none present",
      bytes: `02${"00".repeat(19)}aa${"00".repeat(7)}01ff01`,
      offset: 31,
    },
    { name: "LATCH cut short", bytes: "0100", offset: 1 },
  ])("$name is truncated at byte $offset, where the reference decoder stops", ({
    bytes,
    offset,
  }) => {
    // #given
    const data = hexToBytes(`0x${bytes}`);
    // #when
    const error = decodeError(data, 2);
    // #then
    expect({ code: error.code, offset: error.offset }).toEqual({
      code: "truncated record",
      offset,
    });
  });

  it("reports the element index of the failing record", () => {
    // #given a valid NAND followed by opcode 0x07
    const data = hexToBytes("0x0000000200000307");
    // #when
    const error = decodeError(data, 2);
    // #then
    expect({
      code: error.code,
      offset: error.offset,
      element: error.element,
    }).toEqual({
      code: "bad opcode",
      offset: 7,
      element: 1,
    });
  });

  it("rejects an nIn outside TAP-02's range", () => {
    // #given / #when / #then
    expect(() => decodeNetlist(new Uint8Array(), 65_537)).toThrow(RangeError);
  });
});

describe("encodeNetlist rejects values the wire format cannot hold", () => {
  it.each<{ name: string; element: Element }>([
    {
      name: "a signal index above u24",
      element: { op: "NAND", a: 2 ** 24, b: 0 },
    },
    { name: "a negative signal index", element: { op: "LATCH", d: -1 } },
    {
      name: "a REF whose ins disagree with nIns",
      element: {
        op: "REF",
        cpu: "0x00000000000000000000000000000000000000aa",
        id: 1n,
        nIns: 2,
        nOuts: 1,
        ins: [2],
      },
    },
    {
      name: "a REF with more than 255 outputs",
      element: {
        op: "REF",
        cpu: "0x00000000000000000000000000000000000000aa",
        id: 1n,
        nIns: 0,
        nOuts: 256,
        ins: [],
      },
    },
    {
      name: "a REF id above u64",
      element: {
        op: "REF",
        cpu: "0x00000000000000000000000000000000000000aa",
        id: 2n ** 64n,
        nIns: 0,
        nOuts: 1,
        ins: [],
      },
    },
    {
      name: "a REF cpu that is not 20 bytes",
      element: { op: "REF", cpu: "0xaa", id: 1n, nIns: 0, nOuts: 1, ins: [] },
    },
  ])("throws RangeError for $name", ({ element }) => {
    // #given / #when / #then
    expect(() => encodeNetlist([element])).toThrow(RangeError);
  });
});

describe("netlistDigest", () => {
  it("is keccak256 of the bytes", () => {
    // #given the X Layer XOR #1 bytes; expected value from `cast keccak`
    const bytes = hexToBytes(X_LAYER_XOR_1);
    // #when
    const digest = netlistDigest(bytes);
    // #then
    expect(digest).toBe(
      "0x564b93679937b8cbafd5ae8fd11f7caf200606f267f1cdb37a38f95e361b2a0f",
    );
  });

  it("hashes empty bytes to keccak256 of nothing", () => {
    // #given / #when / #then
    expect(netlistDigest(new Uint8Array())).toBe(
      "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470",
    );
  });
});
