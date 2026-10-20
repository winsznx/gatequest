import { MACHINES, MISSIONS } from "@gatequest/content";
import {
  applyCommand,
  type Circuit,
  evaluate,
  truthTable,
} from "@gatequest/logic";
import { type Bit, type ChainEvaluation, packBits } from "@gatequest/tapeout";
import { describe, expect, it } from "vitest";
import { toggleBit } from "./bits";
import { actuation, narrate } from "./machine-state";
import {
  boardKey,
  type ChainRun,
  castCommand,
  chainRunState,
  circuitPorts,
  compareRows,
  comparisonReceipt,
  fitBits,
  layoutKey,
  localSource,
  machinePorts,
  partCounts,
  referenceChain,
  referenceRead,
  replaceBoardCommand,
  rowVerdict,
  workshopState,
} from "./mission-machine";
import { rpcHost } from "./rpc-host";
import type { ChainTable } from "./use-chain-read";

const CPU = "0x40dd85697dfBBa97887c6dD058d2396eDd83e826" as const;
const TARGET = { cpu: CPU, id: 1n, label: "AND #1 on GateSmith" };

function mission(id: string): (typeof MISSIONS)[number] {
  const found = MISSIONS.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`no mission ${id}`);
  return found;
}

function row(
  inputs: Bit[],
  outputs: Bit[],
  batch = { startedAt: 1_000, completedAt: 1_400, latencyMs: 400 },
): ChainEvaluation {
  return {
    chainId: 196,
    cpu: CPU,
    id: 1n,
    inputs,
    packedInput: packBits(inputs),
    packedOutput: packBits(outputs),
    outputs,
    blockNumber: 73_523_500n,
    rpcUrl: "https://rpc.xlayer.tech",
    calldata: "0xabcdef",
    via: "multicall3",
    ...batch,
  };
}

const AND_ROWS = [
  row([0, 0], [0]),
  row([1, 0], [0]),
  row([0, 1], [0]),
  row([1, 1], [1]),
];

describe("workshopState", () => {
  it("drives the machine from the local draft and labels it as such", () => {
    // #given
    const loadingGate = mission("loading-gate");
    const ports = machinePorts(MACHINES["loading-gate"]);
    const bits: Bit[] = [1, 1];
    // #when
    const state = workshopState({
      ports,
      bits,
      evaluation: evaluate(loadingGate.solution, bits),
      source: localSource(loadingGate.solution),
      chain: null,
    });
    // #then
    expect(state.driver).toBe("local");
    expect(state.local).toEqual({ source: "LOCAL_DRAFT", outputs: [1] });
    expect(state.inputs.map((input) => input.label)).toEqual([
      "Sensor A",
      "Sensor B",
    ]);
    expect(narrate(state)).toBe(
      "Sensor A=1 · Sensor B=1 → Circuit output 1 → gate opens (local preview)",
    );
  });

  it("shows no signal on the starter board, where nothing is wired", () => {
    // #given
    const loadingGate = mission("loading-gate");
    const bits: Bit[] = [0, 0];
    // #when
    const state = workshopState({
      ports: machinePorts(MACHINES["loading-gate"]),
      bits,
      evaluation: evaluate(loadingGate.starter, bits),
      source: localSource(loadingGate.starter),
      chain: null,
    });
    // #then
    expect(actuation(state).status).toBe("no-signal");
  });

  it("previews a draft with modules as a composition", () => {
    // #given
    const press = mission("press");
    // #when
    const source = localSource(press.solution);
    // #then
    expect(source).toBe("LOCAL_REF_PREVIEW");
  });

  it("counts a board's NAND gates and modules apart, as the logic bay shows them", () => {
    // #given
    const press = mission("press");
    // #when
    const counts = [press.solution, press.starter].map(partCounts);
    // #then
    expect(counts).toEqual([
      { nandCount: 0, moduleCount: 2 },
      { nandCount: 0, moduleCount: 0 },
    ]);
  });
});

describe("chainRunState", () => {
  const ports = machinePorts(MACHINES.press);
  const RUN: ChainRun = {
    ref: { cpu: CPU, id: 4n },
    source: "CHAIN_USER_PUBLISHED",
    label: "your circuit #4 on GateQuest",
    sentence: "your circuit #4 on GateQuest",
    table: [[0], [0], [0], [0], [0], [0], [0], [1]],
    subject: "the circuit you published",
  };

  it("previews the published circuit from its local table until X Layer answers", () => {
    // #given
    const bits: Bit[] = [1, 1, 1];
    // #when
    const state = chainRunState({
      ports,
      bits,
      run: RUN,
      read: { status: "pending", inputs: bits, startedAt: 0 },
    });
    // #then
    expect(actuation(state)).toEqual({
      outputs: [1],
      source: "LOCAL_REF_PREVIEW",
      status: "preview",
    });
  });

  it("moves the machine with X Layer's answer for the inputs on screen", () => {
    // #given
    const bits: Bit[] = [1, 1, 1];
    // #when
    const state = chainRunState({
      ports,
      bits,
      run: RUN,
      read: { status: "done", inputs: bits, evaluation: row(bits, [1]) },
    });
    // #then
    expect(actuation(state)).toEqual({
      outputs: [1],
      source: "CHAIN_USER_PUBLISHED",
      status: "live",
    });
    expect(narrate(state)).toBe(
      "Guard closed=1 · Left button=1 · Right button=1 → your circuit #4 on GateQuest returned 1 at block 73,523,500 → press stamps",
    );
  });
});

describe("circuitPorts", () => {
  it("reads switches and lamps from the circuit's terminals in index order", () => {
    // #given
    const circuit: Circuit = {
      schemaVersion: 1,
      id: "imported",
      name: "Imported",
      nodes: [
        {
          id: "b",
          kind: "INPUT",
          name: "b",
          label: "B",
          index: 1,
          position: { x: 0, y: 0 },
        },
        {
          id: "a",
          kind: "INPUT",
          name: "a",
          label: "A",
          index: 0,
          position: { x: 0, y: 0 },
        },
        {
          id: "sum",
          kind: "OUTPUT",
          name: "sum",
          label: "Sum",
          index: 0,
          position: { x: 0, y: 0 },
        },
      ],
      wires: [],
    };
    // #when
    const ports = circuitPorts(circuit);
    // #then
    expect(ports.inputs.map((port) => port.label)).toEqual(["A", "B"]);
    expect(ports.outputs).toEqual([
      {
        name: "sum",
        label: "Sum",
        phrases: {
          on: "Sum lamp on",
          off: "Sum lamp off",
          floating: "Sum lamp has no signal",
        },
      },
    ]);
  });
});

describe("bits", () => {
  it("pads missing switches with 0 and drops extra ones", () => {
    expect(fitBits([1], 3)).toEqual([1, 0, 0]);
    expect(fitBits([1, 1, 1], 2)).toEqual([1, 1]);
  });

  it("flips one switch", () => {
    expect(toggleBit([0, 1, 0], 1)).toEqual([0, 0, 0]);
    expect(toggleBit([0, 1, 0], 2)).toEqual([0, 1, 1]);
  });
});

describe("boardKey", () => {
  it("ignores where parts sit", () => {
    // #given
    const solution = mission("loading-gate").solution;
    // #when
    const moved = applyCommand(solution, {
      type: "moveNode",
      nodeId: "nand-1",
      position: { x: 999, y: 12 },
    });
    // #then
    expect(boardKey(moved)).toBe(boardKey(solution));
    expect(layoutKey(moved)).not.toBe(layoutKey(solution));
  });

  it("changes when a wire changes", () => {
    // #given
    const solution = mission("loading-gate").solution;
    // #when
    const cut = applyCommand(solution, {
      type: "disconnect",
      wireId: "wire-5",
    });
    // #then
    expect(boardKey(cut)).not.toBe(boardKey(solution));
  });
});

describe("replaceBoardCommand", () => {
  it("turns any board into the target in one batch", () => {
    // #given
    const diverter = mission("diverter");
    const halfWired = applyCommand(diverter.starter, {
      type: "batch",
      commands: [
        {
          type: "addNode",
          node: { id: "nand-7", kind: "NAND", position: { x: 96, y: 0 } },
        },
        {
          type: "connect",
          wire: {
            id: "wire-1",
            from: { node: "in-0", pin: "out" },
            to: { node: "nand-7", pin: "a" },
          },
        },
      ],
    });
    // #when
    const command = replaceBoardCommand(halfWired, diverter.solution);
    // #then
    expect(command?.type).toBe("batch");
    if (command === null) return;
    const result = applyCommand(halfWired, command);
    expect(layoutKey(result)).toBe(layoutKey(diverter.solution));
    expect(truthTable(result).map((r) => r.outputs)).toEqual([
      [0],
      [1],
      [1],
      [0],
    ]);
  });

  it("does nothing when the board already matches", () => {
    const starter = mission("press").starter;
    expect(replaceBoardCommand(starter, starter)).toBeNull();
  });
});

describe("referenceRead", () => {
  const done: ChainTable = { status: "done", rows: AND_ROWS, elapsedMs: 420 };

  it("is absent until a comparison is asked for", () => {
    expect(referenceRead({ status: "idle" }, [1, 1], true)).toBeNull();
  });

  it("stays pending for the inputs on screen while the table is in flight", () => {
    // #when
    const read = referenceRead(
      { status: "pending", startedAt: 5 },
      [1, 0],
      true,
    );
    // #then
    expect(read).toEqual({ status: "pending", inputs: [1, 0], startedAt: 5 });
  });

  it("returns the chain row for exactly the inputs on screen", () => {
    // #when
    const read = referenceRead(done, [1, 1], true);
    // #then
    expect(read?.status).toBe("done");
    if (read?.status !== "done") return;
    expect(read.inputs).toEqual([1, 1]);
    expect(read.evaluation.outputs).toEqual([1]);
    expect(read.evaluation.blockNumber).toBe(73_523_500n);
  });

  it("shows no chain value once the draft changed after the comparison", () => {
    expect(referenceRead(done, [1, 1], false)).toBeNull();
  });

  it("keeps a comparison asked for an earlier draft out of the scene while it is on its way", () => {
    // #when the draft changed while the table was still in flight
    const read = referenceRead(
      { status: "pending", startedAt: 5 },
      [1, 1],
      false,
    );
    // #then nothing says the board on screen is being compared
    expect(read).toBeNull();
  });

  it("keeps a failed comparison of an earlier draft out of the scene", () => {
    expect(
      referenceRead(
        {
          status: "error",
          code: "RPC_TIMEOUT",
          message:
            "No X Layer RPC endpoint answered in time. All 4 were tried.",
          retryable: true,
        },
        [1, 1],
        false,
      ),
    ).toBeNull();
  });

  it("carries the table's time from request to answer onto the row", () => {
    const read = referenceRead(done, [1, 1], true);
    expect(read?.status === "done" ? read.elapsedMs : null).toBe(420);
  });

  it("shows the chain value while the draft gives no signal, and never calls it a match", () => {
    // #given the loading gate starter, with nothing wired
    const loadingGate = mission("loading-gate");
    const bits: Bit[] = [0, 0];
    const evaluation = evaluate(loadingGate.starter, bits);
    const read = referenceRead(done, bits, true);
    // #when the scene's state is built from it
    const state = workshopState({
      ports: machinePorts(MACHINES["loading-gate"]),
      bits,
      evaluation,
      source: "LOCAL_DRAFT",
      chain: referenceChain(TARGET, read),
    });
    // #then the reference row is shown and the narration says there is nothing to compare
    expect({
      read: read?.status,
      narration: narrate(state),
    }).toEqual({
      read: "done",
      narration:
        "Sensor A=0 · Sensor B=0 → Circuit output ? → gate has no signal (local preview). AND #1 on GateSmith returned 0 at block 73,523,500, but your draft gives no signal to compare",
    });
  });

  it("passes a failed read through with its message, never a value", () => {
    // #when
    const read = referenceRead(
      {
        status: "error",
        code: "RPC_TIMEOUT",
        message: "No X Layer RPC endpoint answered in time. All 4 were tried.",
        retryable: true,
      },
      [0, 1],
      true,
    );
    // #then
    expect(read).toEqual({
      status: "error",
      inputs: [0, 1],
      code: "RPC_TIMEOUT",
      message: "No X Layer RPC endpoint answered in time. All 4 were tried.",
      retryable: true,
    });
  });

  it("feeds the scene's second readout as an X Layer reference", () => {
    // #given
    const loadingGate = mission("loading-gate");
    const bits: Bit[] = [1, 1];
    const evaluation = evaluate(loadingGate.solution, bits);
    const read = referenceRead(done, bits, true);
    // #when
    const state = workshopState({
      ports: machinePorts(MACHINES["loading-gate"]),
      bits,
      evaluation,
      source: "LOCAL_DRAFT",
      chain: referenceChain(TARGET, read),
    });
    // #then
    expect(state.chain?.source).toBe("CHAIN_REFERENCE");
    expect(narrate(state)).toBe(
      "Sensor A=1 · Sensor B=1 → Circuit output 1 → gate opens (local preview). AND #1 on GateSmith returned 1 at block 73,523,500, the same as your draft",
    );
  });
});

describe("compareRows", () => {
  it("matches only settled local outputs that equal the chain's", () => {
    expect(rowVerdict([1], [1])).toBe("match");
    expect(rowVerdict([0], [1])).toBe("differs");
    expect(rowVerdict([null], [1])).toBe("no-signal");
  });

  it("pairs each chain row with the draft's outputs for the same packed input", () => {
    // #given an OR draft compared with the AND reference
    const local = [[0], [1], [1], [1]] as const;
    // #when
    const rows = compareRows(
      local.map((outputs) => [...outputs]),
      AND_ROWS,
    );
    // #then
    expect(rows.map((r) => r.verdict)).toEqual([
      "match",
      "differs",
      "differs",
      "match",
    ]);
    expect(rows[1]?.packedInput).toBe("0x01");
    expect(rows[1]?.local).toEqual([1]);
    expect(rows[1]?.chain).toEqual([0]);
  });
});

describe("comparisonReceipt", () => {
  it("reports the block, the endpoint, the wait and the call's own time for a single call", () => {
    // #when
    const receipt = comparisonReceipt(AND_ROWS, 420);
    // #then
    expect(receipt).toMatchObject({
      blockNumber: 73_523_500n,
      rpcHost: "rpc.xlayer.tech",
      elapsedMs: 420,
      callMs: 400,
      calls: 1,
      failover: null,
    });
  });

  it("adds up the eth_call times when a table took several calls", () => {
    // #given
    const later = { startedAt: 1_500, completedAt: 1_800, latencyMs: 300 };
    // #when
    const receipt = comparisonReceipt(
      [row([0], [0]), row([1], [1], later)],
      760,
    );
    // #then
    expect(receipt?.callMs).toBe(700);
    expect(receipt?.calls).toBe(2);
    expect(receipt?.elapsedMs).toBe(760);
  });

  it("names the endpoints that gave no answer before the one that did", () => {
    // #given rows answered by the second endpoint in X_LAYER.rpcUrls
    const rows = AND_ROWS.map((evaluation) => ({
      ...evaluation,
      rpcUrl: "https://xlayerrpc.okx.com",
    }));
    // #when
    const receipt = comparisonReceipt(rows, 5_492);
    // #then
    expect(receipt?.failover).toBe("after rpc.xlayer.tech gave no answer");
  });

  it("is null with no rows", () => {
    expect(comparisonReceipt([], 0)).toBeNull();
  });
});

describe("castCommand", () => {
  it("repeats row 0 directly against the processor at the same block", () => {
    // #given
    const [first] = AND_ROWS;
    if (!first) throw new Error("no row");
    // #when
    const command = castCommand(first);
    // #then
    expect(command).toBe(
      `cast call ${CPU} "eval(uint256,bytes)(bytes)" 1 0x00 --block 73523500 --rpc-url https://rpc.xlayer.tech`,
    );
  });
});

describe("rpcHost", () => {
  it("keeps an unparseable endpoint whole", () => {
    expect(rpcHost("not a url")).toBe("not a url");
    expect(rpcHost("https://196.rpc.thirdweb.com/abc")).toBe(
      "196.rpc.thirdweb.com",
    );
  });
});

describe("mission solutions", () => {
  it("pass their own mission, which is the check the workshop runs", () => {
    for (const candidate of MISSIONS) {
      const outputs = truthTable(candidate.solution).map((r) => r.outputs);
      expect(outputs).toEqual(candidate.expected);
    }
  });
});
