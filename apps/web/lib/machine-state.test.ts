import type { Bit, ChainEvaluation } from "@gatequest/tapeout";
import { describe, expect, it } from "vitest";
import {
  actuation,
  isMismatch,
  type MachineState,
  narrate,
} from "./machine-state";

const CPU = "0x839bdD6fa7A66416A609A735e11DE5411B98574e" as const;
const TARGET = { cpu: CPU, id: 1n, label: "published AND module" };

function evaluation(inputs: Bit[], outputs: Bit[]): ChainEvaluation {
  return {
    chainId: 196,
    cpu: CPU,
    id: 1n,
    inputs,
    packedInput: "0x01",
    packedOutput: "0x00",
    outputs,
    blockNumber: 73513287n,
    rpcUrl: "https://rpc.xlayer.tech",
    calldata: "0x",
    via: "multicall3",
    startedAt: 0,
    completedAt: 1,
    latencyMs: 1,
  };
}

function gate(
  bits: [Bit, Bit],
  local: (0 | 1 | null)[],
  chain: MachineState["chain"],
  driver: MachineState["driver"] = "local",
): MachineState {
  return {
    inputs: [
      { name: "sensorA", label: "Sensor A", bit: bits[0] },
      { name: "sensorB", label: "Sensor B", bit: bits[1] },
    ],
    outputs: [
      {
        name: "gateOpen",
        label: "Gate",
        phrases: {
          on: "gate opens",
          off: "gate stays shut",
          floating: "gate has no signal",
        },
      },
    ],
    local: { source: "LOCAL_DRAFT", outputs: local },
    chain,
    driver,
  };
}

function doneRead(bits: [Bit, Bit], outputs: Bit[]): MachineState["chain"] {
  return {
    source: "CHAIN_REFERENCE",
    target: TARGET,
    read: {
      status: "done",
      inputs: bits,
      evaluation: evaluation(bits, outputs),
    },
  };
}

describe("actuation", () => {
  it("follows the local draft when the driver is local", () => {
    // #given
    const state = gate([1, 0], [0], null);
    // #when
    const result = actuation(state);
    // #then
    expect(result).toEqual({
      outputs: [0],
      source: "LOCAL_DRAFT",
      status: "live",
    });
  });

  it("reports no signal for a floating local output", () => {
    // #given
    const state = gate([1, 1], [null], null);
    // #when
    const result = actuation(state);
    // #then
    expect(result.status).toBe("no-signal");
  });

  it("shows a labelled preview while the chain read is pending", () => {
    // #given
    const state = gate(
      [1, 1],
      [1],
      {
        source: "CHAIN_REFERENCE",
        target: TARGET,
        read: { status: "pending", inputs: [1, 1], startedAt: 0 },
      },
      "chain",
    );
    // #when
    const result = actuation(state);
    // #then
    expect(result).toEqual({
      outputs: [1],
      source: "LOCAL_DRAFT",
      status: "preview",
    });
  });

  it("switches to the chain value once it arrives for the current inputs", () => {
    // #given
    const state = gate([1, 1], [1], doneRead([1, 1], [1]), "chain");
    // #when
    const result = actuation(state);
    // #then
    expect(result).toEqual({
      outputs: [1],
      source: "CHAIN_REFERENCE",
      status: "live",
    });
  });

  it("detects a mismatch between a known local output and the chain", () => {
    // #given
    const state = gate([1, 1], [0], doneRead([1, 1], [1]), "chain");
    // #when
    const mismatch = isMismatch(state);
    // #then
    expect(mismatch).toBe(true);
  });

  it("freezes the machine on a mismatch instead of picking a side", () => {
    // #given
    const state = gate([1, 1], [0], doneRead([1, 1], [1]), "chain");
    // #when
    const result = actuation(state);
    // #then
    expect(result).toEqual({
      outputs: [null],
      source: "CHAIN_REFERENCE",
      status: "mismatch",
    });
  });

  it("ignores a chain result that belongs to different inputs", () => {
    // #given
    const state = gate([0, 1], [0], doneRead([1, 1], [1]), "chain");
    // #when
    const result = actuation(state);
    // #then
    expect(result.source).toBe("LOCAL_DRAFT");
  });
});

describe("narrate", () => {
  it("matches the PRD strip for a local draft", () => {
    // #given
    const state = gate([1, 0], [0], null);
    // #when
    const text = narrate(state);
    // #then
    expect(text).toBe(
      "Sensor A=1 · Sensor B=0 → Circuit output 0 → gate stays shut (local preview)",
    );
  });

  it("names the packed inputs and the target while waiting", () => {
    // #given
    const state = gate(
      [1, 0],
      [0],
      {
        source: "CHAIN_REFERENCE",
        target: TARGET,
        read: { status: "pending", inputs: [1, 0], startedAt: 0 },
      },
      "chain",
    );
    // #when
    const text = narrate(state);
    // #then
    expect(text).toBe(
      "Local preview: gate stays shut; waiting for published AND module on X Layer (inputs 0x01)",
    );
  });

  it("states the chain value and block when it drives the machine", () => {
    // #given
    const state = gate([1, 1], [1], doneRead([1, 1], [1]), "chain");
    // #when
    const text = narrate(state);
    // #then
    expect(text).toBe(
      "Sensor A=1 · Sensor B=1 → published AND module returned 1 at block 73513287 → gate opens",
    );
  });

  it("says when a reference comparison differs from the draft", () => {
    // #given
    const state = gate([1, 1], [0], doneRead([1, 1], [1]));
    // #when
    const text = narrate(state);
    // #then
    expect(text).toContain("different from your circuit");
  });

  it("does not mention a chain result recorded for other inputs", () => {
    // #given
    const state = gate([0, 1], [0], doneRead([1, 1], [1]), "chain");
    // #when
    const text = narrate(state);
    // #then
    expect(text).not.toContain("returned");
  });

  it("never claims a chain value after an error", () => {
    // #given
    const state = gate(
      [1, 1],
      [1],
      {
        source: "CHAIN_REFERENCE",
        target: TARGET,
        read: {
          status: "error",
          inputs: [1, 1],
          code: "RPC_TIMEOUT",
          message: "the X Layer RPC did not answer in time",
          retryable: true,
        },
      },
      "chain",
    );
    // #when
    const text = narrate(state);
    // #then
    expect(text).toBe(
      "Local preview: gate opens. X Layer result unavailable: the X Layer RPC did not answer in time",
    );
  });
});
