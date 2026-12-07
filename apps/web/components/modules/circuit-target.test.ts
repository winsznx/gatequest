import { describe, expect, it } from "vitest";
import {
  circuitKey,
  circuitPath,
  loadingGateHref,
  parseCircuitId,
  parseProcessorAddress,
} from "./circuit-target";

const CHECKSUMMED = "0x839bdD6fa7A66416A609A735e11DE5411B98574e";

describe("parseProcessorAddress", () => {
  it("accepts a checksummed address unchanged", () => {
    // #given
    const input = CHECKSUMMED;
    // #when
    const result = parseProcessorAddress(input);
    // #then
    expect(result).toEqual({ ok: true, value: CHECKSUMMED });
  });

  it("trims an all-lower-case address and returns it checksummed", () => {
    // #given
    const input = `  ${CHECKSUMMED.toLowerCase()} `;
    // #when
    const result = parseProcessorAddress(input);
    // #then
    expect(result).toEqual({ ok: true, value: CHECKSUMMED });
  });

  it("refuses mixed case that fails the checksum", () => {
    // #given
    const typo = `${CHECKSUMMED.slice(0, -1)}E`;
    // #when
    const result = parseProcessorAddress(typo);
    // #then
    expect(result).toMatchObject({
      ok: false,
      error: expect.stringMatching(/checksum/),
    });
  });

  it.each([
    ["", /Enter the processor's address/],
    ["0x1234", /40 hex characters/],
    [`${CHECKSUMMED}00`, /40 hex characters/],
    [CHECKSUMMED.slice(2), /40 hex characters/],
    ["0xZZ9bdD6fa7A66416A609A735e11DE5411B98574e", /40 hex characters/],
  ])("refuses %j with a reason", (input, reason) => {
    // #when
    const result = parseProcessorAddress(input);
    // #then
    expect(result).toMatchObject({
      ok: false,
      error: expect.stringMatching(reason),
    });
  });
});

describe("parseCircuitId", () => {
  it.each([
    ["1", 1n],
    [" 37 ", 37n],
    ["#37", 37n],
    ["007", 7n],
    [(2n ** 256n - 1n).toString(), 2n ** 256n - 1n],
  ])("reads %j as %s", (input, id) => {
    // #when
    const result = parseCircuitId(input);
    // #then
    expect(result).toEqual({ ok: true, value: id });
  });

  it.each([
    ["", /Enter the circuit id/],
    ["0", /start at 1/],
    ["-1", /whole number/],
    ["1.5", /whole number/],
    ["1e3", /whole number/],
    ["abc", /whole number/],
    [(2n ** 256n).toString(), /too large/],
  ])("refuses %j with a reason", (input, reason) => {
    // #when
    const result = parseCircuitId(input);
    // #then
    expect(result).toMatchObject({
      ok: false,
      error: expect.stringMatching(reason),
    });
  });
});

describe("circuit links", () => {
  it("builds the circuit page path from the chain identity", () => {
    // #when
    const path = circuitPath(CHECKSUMMED, 53n);
    // #then
    expect(path).toBe(`/m/${CHECKSUMMED}/53`);
  });

  it("keys circuits without regard to address case", () => {
    // #when
    const keys = [
      circuitKey(CHECKSUMMED, 1n),
      circuitKey(CHECKSUMMED.toLowerCase(), "1"),
    ];
    // #then
    expect(keys[0]).toBe(keys[1]);
  });

  it("names a curated module by its key in the loading gate link", () => {
    // #when
    const href = loadingGateHref({ moduleKey: "xor-tapeout-1" });
    // #then
    expect(href).toBe("/bench?module=xor-tapeout-1");
  });

  it("names any other circuit by processor and id in the loading gate link", () => {
    // #when
    const href = loadingGateHref({ cpu: CHECKSUMMED, id: 4n });
    // #then
    expect(href).toBe(`/bench?cpu=${CHECKSUMMED}&id=4`);
  });
});
