import type { Bit, ChainEvaluation } from "@gatequest/tapeout";
import { describe, expect, it } from "vitest";
import {
  actuation,
  isMismatch,
  liveNarration,
  type MachineState,
  narrate,
  QUIET_WAIT_MS,
} from "./machine-state";

const CPU = "0x839bdD6fa7A66416A609A735e11DE5411B98574e" as const;
const TARGET = { cpu: CPU, id: 1n, label: "AND #1 on GateSmith" };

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
      "Local preview: gate stays shut; waiting for AND #1 on GateSmith on X Layer (inputs 0x01)",
    );
  });

  it("states the chain value and block when it drives the machine", () => {
    // #given
    const state = gate([1, 1], [1], doneRead([1, 1], [1]), "chain");
    // #when
    const text = narrate(state);
    // #then
    expect(text).toBe(
      "Sensor A=1 · Sensor B=1 → AND #1 on GateSmith returned 1 at block 73,513,287 → gate opens",
    );
  });

  it("says when a reference comparison differs from the draft", () => {
    // #given
    const state = gate([1, 1], [0], doneRead([1, 1], [1]));
    // #when
    const text = narrate(state);
    // #then
    expect(text).toContain("different from your draft");
  });

  it("does not call a comparison matching when the draft has no output", () => {
    // #given
    const state = gate([1, 1], [null], doneRead([1, 1], [1]));
    // #when
    const text = narrate(state);
    // #then
    expect(text).toContain("but your draft gives no signal to compare");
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
          message:
            "No X Layer RPC endpoint answered in time. All 4 were tried.",
          retryable: true,
        },
      },
      "chain",
    );
    // #when
    const text = narrate(state);
    // #then
    expect(text).toBe("Local preview: gate opens. X Layer didn't answer.");
  });

  it("calls the comparison the same as the draft only when it is", () => {
    // #given
    const state = gate([1, 1], [1], doneRead([1, 1], [1]));
    // #when
    const text = narrate(state);
    // #then
    expect(text).toBe(
      "Sensor A=1 · Sensor B=1 → Circuit output 1 → gate opens (local preview). AND #1 on GateSmith returned 1 at block 73,513,287, the same as your draft",
    );
  });

  it("names the local circuit by its subject when one is given", () => {
    // #given an imported circuit rather than a draft
    const imported = gate([1, 1], [0], doneRead([1, 1], [1]));
    imported.local.subject = "the imported circuit";
    // #when
    const text = narrate(imported);
    // #then
    expect(text).toContain("different from the imported circuit");
  });

  it("keeps a failed comparison to a few words, leaving the reason to the readout", () => {
    // #given
    const state = gate([0, 1], [0], {
      source: "CHAIN_REFERENCE",
      target: TARGET,
      read: {
        status: "error",
        inputs: [0, 1],
        code: "CIRCUIT_NOT_FOUND",
        message:
          "That circuit is not available on X Layer. Check the processor address and circuit id.",
        retryable: false,
      },
    });
    // #when
    const text = narrate(state);
    // #then
    expect(text).toBe(
      "Sensor A=0 · Sensor B=1 → Circuit output 0 → gate stays shut (local preview). The X Layer read failed.",
    );
  });
});

describe("narrate, for a machine with two outputs", () => {
  /** The half adder's board: Sum is output 0, Carry output 1. */
  function adder(
    local: (0 | 1 | null)[],
    chain: MachineState["chain"],
    driver: MachineState["driver"] = "local",
  ): MachineState {
    return {
      inputs: [
        { name: "a", label: "A", bit: 1 },
        { name: "b", label: "B", bit: 1 },
      ],
      outputs: [
        {
          name: "sum",
          label: "Sum",
          phrases: {
            on: "sum lamp on",
            off: "sum lamp off",
            floating: "sum lamp has no signal",
          },
        },
        {
          name: "carry",
          label: "Carry",
          phrases: {
            on: "carry lamp on",
            off: "carry lamp off",
            floating: "carry lamp has no signal",
          },
        },
      ],
      local: { source: "LOCAL_REF_PREVIEW", outputs: local },
      chain,
      driver,
    };
  }

  it("names each output instead of running the bits together", () => {
    // #given 1 + 1 on the draft
    const state = adder([0, 1], null);
    // #when
    const sentence = narrate(state);
    // #then
    expect(sentence).toBe(
      "A=1 · B=1 → Sum=0 · Carry=1 → sum lamp off, carry lamp on (local preview from module tables)",
    );
  });

  it("names each output X Layer returned when a parent drives the machine", () => {
    // #given
    const chain: MachineState["chain"] = {
      source: "CHAIN_PARENT_REF_VERIFIED",
      target: {
        cpu: CPU,
        id: 2n,
        label: "prepublished demo composition #2 on GateQuest",
      },
      read: {
        status: "done",
        inputs: [1, 1],
        evaluation: evaluation([1, 1], [0, 1]),
      },
    };
    // #when
    const sentence = narrate(adder([0, 1], chain, "chain"));
    // #then
    expect(sentence).toBe(
      "A=1 · B=1 → prepublished demo composition #2 on GateQuest returned Sum=0 · Carry=1 at block 73,513,287 → sum lamp off, carry lamp on",
    );
  });
});

describe("liveNarration", () => {
  const pending: MachineState["chain"] = {
    source: "CHAIN_REFERENCE",
    target: TARGET,
    read: { status: "pending", inputs: [1, 0], startedAt: 0 },
  };

  it("announces nothing while a quick read that drives the machine is on its way", () => {
    // #given
    const state = gate([1, 0], [0], pending, "chain");
    // #when
    const text = liveNarration(state, { pendingMs: 300 });
    // #then
    expect(text).toBe("");
  });

  it("says it is waiting once a read takes longer than the quiet window", () => {
    // #given
    const state = gate([1, 0], [0], pending, "chain");
    // #when
    const text = liveNarration(state, { pendingMs: QUIET_WAIT_MS });
    // #then
    expect(text).toBe(narrate(state));
  });

  it("announces the settled answer", () => {
    // #given
    const state = gate([1, 1], [1], doneRead([1, 1], [1]), "chain");
    // #when
    const text = liveNarration(state, { pendingMs: null });
    // #then
    expect(text).toBe(narrate(state));
  });

  it("announces a local result at once and leaves out a comparison still on its way", () => {
    // #given
    const state = gate([1, 0], [0], pending);
    // #when
    const text = liveNarration(state, { pendingMs: 200 });
    // #then
    expect(text).toBe(
      "Sensor A=1 · Sensor B=0 → Circuit output 0 → gate stays shut (local preview)",
    );
  });

  it("holds every announcement while quiet", () => {
    // #given
    const state = gate([1, 1], [1], null);
    // #when
    const text = liveNarration(state, { pendingMs: null, quiet: true });
    // #then
    expect(text).toBe("");
  });
});
