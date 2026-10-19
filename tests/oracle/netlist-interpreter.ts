/**
 * Reference TAP-02 evaluator for one combinational beat, reading records
 * straight from the netlist bytes (§2) without any decoder from the code under
 * test. It enforces what every compiled draft must satisfy: known opcodes,
 * complete records, backward references only (§3.4) and at least nOut element
 * signals (§3.3). LATCH is rejected because compiled drafts are combinational.
 */
import type { Bit } from "./boolean-oracle";
import { nand } from "./boolean-oracle";

export interface ChildNetlist {
  cpu: string;
  id: bigint;
  nIn: number;
  nOut: number;
  bytes: Uint8Array;
}

export interface NetlistRun {
  /** Every signal: constants 0 and 1, the inputs, then element outputs in record order. */
  signals: Bit[];
  /** The last nOut signals (§4 step 4). */
  outputs: Bit[];
}

export class OracleNetlistError extends Error {
  override name = "OracleNetlistError";
}

const MAX_REF_DEPTH = 16;
const NAND_OPCODE = 0x00;
const LATCH_OPCODE = 0x01;
const REF_OPCODE = 0x02;

export function interpretNetlist(
  bytes: Uint8Array,
  shape: { nIn: number; nOut: number },
  inputs: readonly Bit[],
  children: readonly ChildNetlist[] = [],
  depth = 0,
): NetlistRun {
  if (inputs.length !== shape.nIn) {
    throw new OracleNetlistError(
      `expected ${shape.nIn} inputs, got ${inputs.length}`,
    );
  }
  if (depth > MAX_REF_DEPTH) {
    throw new OracleNetlistError(`REF nesting deeper than ${MAX_REF_DEPTH}`);
  }

  const signals: Bit[] = [0, 1, ...inputs];
  let offset = 0;

  const take = (count: number): Uint8Array => {
    if (offset + count > bytes.length) {
      throw new OracleNetlistError(`truncated record at byte ${offset}`);
    }
    const slice = bytes.subarray(offset, offset + count);
    offset += count;
    return slice;
  };
  const unsigned = (count: number): bigint =>
    take(count).reduce((value, byte) => value * 256n + BigInt(byte), 0n);
  const u24 = (): number => Number(unsigned(3));
  const read = (signal: number, firstOut: number, record: string): Bit => {
    const value = signal < firstOut ? signals[signal] : undefined;
    if (value === undefined) {
      throw new OracleNetlistError(
        `${record} reads signal ${signal}, which is not before its first output ${firstOut}`,
      );
    }
    return value;
  };

  while (offset < bytes.length) {
    const recordStart = offset;
    const firstOut = signals.length;
    const opcode = Number(unsigned(1));

    if (opcode === NAND_OPCODE) {
      const record = `NAND at byte ${recordStart}`;
      const a = read(u24(), firstOut, record);
      const b = read(u24(), firstOut, record);
      signals.push(nand(a, b));
    } else if (opcode === REF_OPCODE) {
      const record = `REF at byte ${recordStart}`;
      const cpu = `0x${Array.from(take(20), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
      const id = unsigned(8);
      const nIns = Number(unsigned(1));
      const nOuts = Number(unsigned(1));
      const childInputs: Bit[] = [];
      for (let pin = 0; pin < nIns; pin++)
        childInputs.push(read(u24(), firstOut, record));

      const child = children.find(
        (candidate) =>
          candidate.cpu.toLowerCase() === cpu && candidate.id === id,
      );
      if (!child) {
        throw new OracleNetlistError(
          `${record} names ${cpu} #${id}, which the test did not provide`,
        );
      }
      if (child.nIn !== nIns || child.nOut !== nOuts) {
        throw new OracleNetlistError(
          `${record} declares ${nIns} in / ${nOuts} out, but ${cpu} #${id} has ${child.nIn} / ${child.nOut}`,
        );
      }
      const run = interpretNetlist(
        child.bytes,
        child,
        childInputs,
        children,
        depth + 1,
      );
      signals.push(...run.outputs);
    } else if (opcode === LATCH_OPCODE) {
      throw new OracleNetlistError(
        `LATCH at byte ${recordStart}: compiled drafts must be combinational`,
      );
    } else {
      throw new OracleNetlistError(
        `bad opcode 0x${opcode.toString(16).padStart(2, "0")} at byte ${recordStart}`,
      );
    }
  }

  const produced = signals.length - 2 - shape.nIn;
  if (shape.nOut < 1 || produced < shape.nOut) {
    throw new OracleNetlistError(
      `elements produce ${produced} signals, fewer than nOut = ${shape.nOut}`,
    );
  }
  return { signals, outputs: signals.slice(signals.length - shape.nOut) };
}
