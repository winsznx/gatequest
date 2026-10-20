import { getModule, MACHINES } from "@gatequest/content";
import {
  type Bit,
  type ChainEvaluation,
  indexToBits,
  packBits,
} from "@gatequest/tapeout";
import { describe, expect, it } from "vitest";
import { toggleBit } from "./bits";
import { actuation, type ChainRead, narrate } from "./machine-state";
import {
  allInputRows,
  curatedMachineModule,
  fitsMachine,
  loadingGateFit,
  missionFit,
  moduleLinkKey,
  moduleMachineState,
  parseModuleLink,
  rowsDiffering,
  tableRowRead,
} from "./module-machine";

const GATE = MACHINES["loading-gate"];
const AND = curatedMachineModule(getModule("and-gatesmith-1"));
const OR = curatedMachineModule(getModule("or-cerebr-2"));
const XOR = curatedMachineModule(getModule("xor-tapeout-1"));
const LOADING_GATE_ROWS: Bit[][] = [[0], [0], [0], [1]];
const UNLISTED_CPU = "0x1111111111111111111111111111111111111111" as const;
const IDLE: ChainRead = { status: "idle" };

function row(inputs: Bit[], outputs: Bit[]): ChainEvaluation {
  return {
    chainId: 196,
    cpu: AND.cpu,
    id: 1n,
    inputs,
    packedInput: packBits(inputs),
    packedOutput: packBits(outputs),
    outputs,
    blockNumber: 73_600_000n,
    rpcUrl: "https://rpc.xlayer.tech",
    calldata: "0x",
    via: "multicall3",
    startedAt: 0,
    completedAt: 412,
    latencyMs: 412,
  };
}

function done(inputs: Bit[], outputs: Bit[]): ChainRead {
  return { status: "done", inputs, evaluation: row(inputs, outputs) };
}

function params(
  entries: Record<string, string>,
): (name: string) => string | null {
  const search = new URLSearchParams(entries);
  return (name) => search.get(name);
}

/** A one-output table from a 4-bit code: bit i is the output for packed input i. */
function tableFromCode(code: number): Bit[][] {
  return indexToBits(code, 4).map((bit) => [bit]);
}

describe("moduleMachineState", () => {
  it("leaves the gate without a signal on every row while the bay is empty", () => {
    // #given
    const rows = allInputRows(2);
    // #when
    const states = rows.map((inputs) =>
      moduleMachineState({ machine: GATE, inputs, module: null, read: IDLE }),
    );
    // #then
    expect(
      states.map((state) => ({
        local: state.local,
        chain: state.chain,
        driver: state.driver,
        status: actuation(state).status,
      })),
    ).toEqual(
      rows.map(() => ({
        local: { source: "LOCAL_DRAFT", outputs: [null] },
        chain: null,
        driver: "local",
        status: "no-signal",
      })),
    );
  });

  it("says in the strip that an empty bay gives the gate no signal", () => {
    // #given
    const state = moduleMachineState({
      machine: GATE,
      inputs: [1, 1],
      module: null,
      read: IDLE,
    });
    // #when
    const sentence = narrate(state);
    // #then
    expect(sentence).toBe(
      "Sensor A=1 · Sensor B=1 → Circuit output ? → gate has no signal (local preview)",
    );
  });

  it("ignores a chain read while the bay is empty", () => {
    // #given
    const read = done([1, 1], [1]);
    // #when
    const state = moduleMachineState({
      machine: GATE,
      inputs: [1, 1],
      module: null,
      read,
    });
    // #then
    expect(actuation(state).outputs).toEqual([null]);
  });

  it("previews every row from the installed module's cached table", () => {
    // #given
    const rows = allInputRows(2);
    // #when
    const previews = rows.map(
      (inputs) =>
        moduleMachineState({ machine: GATE, inputs, module: AND, read: IDLE })
          .local,
    );
    // #then
    expect(previews).toEqual(
      LOADING_GATE_ROWS.map((outputs) => ({
        source: "LOCAL_REF_PREVIEW",
        outputs,
      })),
    );
  });

  it("names the X Layer target and hands the gate to the chain once a module is in", () => {
    // #given
    const read: ChainRead = { status: "pending", inputs: [1, 1], startedAt: 0 };
    // #when
    const state = moduleMachineState({
      machine: GATE,
      inputs: [1, 1],
      module: AND,
      read,
    });
    // #then
    expect({ driver: state.driver, chain: state.chain }).toEqual({
      driver: "chain",
      chain: {
        source: "CHAIN_REFERENCE",
        target: {
          cpu: "0x40dd85697dfBBa97887c6dD058d2396eDd83e826",
          id: 1n,
          label: "AND #1 on GateSmith",
        },
        read,
      },
    });
  });

  it("shows a labelled preview while X Layer has not answered", () => {
    // #given
    const state = moduleMachineState({
      machine: GATE,
      inputs: [1, 1],
      module: AND,
      read: { status: "pending", inputs: [1, 1], startedAt: 0 },
    });
    // #when
    const sentence = narrate(state);
    // #then
    expect(sentence).toBe(
      "Local preview: gate opens; waiting for AND #1 on GateSmith on X Layer (inputs 0x03)",
    );
  });

  it("moves the gate with the X Layer answer for the inputs on screen", () => {
    // #given
    const state = moduleMachineState({
      machine: GATE,
      inputs: [1, 1],
      module: AND,
      read: done([1, 1], [1]),
    });
    // #when
    const sentence = narrate(state);
    // #then
    expect(sentence).toBe(
      "Sensor A=1 · Sensor B=1 → AND #1 on GateSmith returned 1 at block 73,600,000 → gate opens",
    );
  });

  it("does not let an answer for other inputs move the gate", () => {
    // #given
    const state = moduleMachineState({
      machine: GATE,
      inputs: [1, 0],
      module: AND,
      read: done([1, 1], [1]),
    });
    // #when
    const result = actuation(state);
    // #then
    expect(result).toEqual({
      outputs: [0],
      source: "LOCAL_REF_PREVIEW",
      status: "preview",
    });
  });

  it("copies the machine's ports out of the frozen content", () => {
    // #given
    const state = moduleMachineState({
      machine: GATE,
      inputs: [0, 1],
      module: null,
      read: IDLE,
    });
    // #when
    const phrases = state.outputs[0]?.phrases;
    // #then
    expect(Object.isFrozen(phrases)).toBe(false);
  });

  it("reads a missing switch position as 0", () => {
    // #given
    const inputs: Bit[] = [1];
    // #when
    const state = moduleMachineState({
      machine: GATE,
      inputs,
      module: AND,
      read: IDLE,
    });
    // #then
    expect(state.inputs.map((input) => input.bit)).toEqual([1, 0]);
  });
});

describe("fitsMachine", () => {
  it("takes a two-input, one-output stateless module for the loading gate", () => {
    // #given
    const shape = { nIn: 2, nOut: 1, nState: 0 };
    // #when
    const fits = fitsMachine(GATE, shape);
    // #then
    expect(fits).toBe(true);
  });

  it("refuses modules with other pin counts or with state", () => {
    // #given
    const shapes = [
      { nIn: 2, nOut: 2, nState: 0 },
      { nIn: 3, nOut: 1, nState: 0 },
      { nIn: 2, nOut: 1, nState: 1 },
    ];
    // #when
    const fits = shapes.map((shape) => fitsMachine(GATE, shape));
    // #then
    expect(fits).toEqual([false, false, false]);
  });
});

describe("rowsDiffering", () => {
  const rows = allInputRows(2).map((inputs, index) =>
    row(inputs, [index === 3 ? 1 : 0]),
  );

  it("finds no difference when X Layer answers every row as the local table does", () => {
    expect(rowsDiffering(rows.toReversed(), LOADING_GATE_ROWS)).toEqual([]);
  });

  it("names, in packed order, the rows where X Layer answers differently", () => {
    // #given a local table for OR
    const or = [[0], [1], [1], [1]] as const;
    // #when
    const differing = rowsDiffering(
      rows.toReversed(),
      or.map((outputs) => [...outputs]),
    );
    // #then
    expect(differing).toEqual([1, 2]);
  });
});

describe("tableRowRead", () => {
  const rows = allInputRows(2).map((inputs) => row(inputs, [0]));

  it("answers with the table's row for the inputs on screen", () => {
    // #given
    const inputs: Bit[] = [0, 1];
    // #when
    const read = tableRowRead(rows, inputs);
    // #then
    expect(read).toEqual({ status: "done", inputs, evaluation: rows[2] });
  });

  it("carries the table read's time from request to answer", () => {
    const read = tableRowRead(rows, [1, 1], 812);
    expect(read.status === "done" ? read.elapsedMs : null).toBe(812);
  });

  it("stays idle when the table holds no row for these inputs", () => {
    // #given
    const partial = rows.slice(0, 2);
    // #when
    const read = tableRowRead(partial, [1, 1]);
    // #then
    expect(read).toEqual({ status: "idle" });
  });
});

describe("toggleBit", () => {
  it("flips one switch and leaves the other", () => {
    // #given
    const bits: Bit[] = [0, 1];
    // #when
    const flipped = [toggleBit(bits, 0), toggleBit(bits, 1)];
    // #then
    expect(flipped).toEqual([
      [1, 1],
      [0, 0],
    ]);
  });
});

describe("missionFit", () => {
  it("finds the rows where an OR module opens the gate against the rule", () => {
    // #given
    const table = OR.truthTable;
    // #when
    const fit = missionFit(table, LOADING_GATE_ROWS);
    // #then
    expect(fit).toEqual({ extraOn: [1, 2], missingOn: [] });
  });

  it("finds the rows where an XOR module opens and holds the gate against the rule", () => {
    // #given
    const table = XOR.truthTable;
    // #when
    const fit = missionFit(table, LOADING_GATE_ROWS);
    // #then
    expect(fit).toEqual({ extraOn: [1, 2], missingOn: [3] });
  });
});

describe("loadingGateFit", () => {
  it("confirms that an AND module follows the loading gate's rule", () => {
    // #given
    const table = AND.truthTable;
    // #when
    const fit = loadingGateFit(table);
    // #then
    expect(fit).toEqual({
      matches: true,
      sentence:
        "This module opens the gate only when both sensors see a parcel, as the loading gate needs.",
    });
  });

  it("says that an OR module also opens the gate for one sensor", () => {
    // #given
    const table = OR.truthTable;
    // #when
    const fit = loadingGateFit(table);
    // #then
    expect(fit.sentence).toBe(
      "This module also opens the gate when only one sensor sees a parcel.",
    );
  });

  it("says how an XOR module differs in both directions", () => {
    // #given
    const table = XOR.truthTable;
    // #when
    const fit = loadingGateFit(table);
    // #then
    expect(fit).toEqual({
      matches: false,
      sentence:
        "This module opens the gate when only one sensor sees a parcel, and keeps it shut when both sensors do.",
    });
  });

  it("names the sensor when only one of the two opens the gate", () => {
    // #given
    const tables = [tableFromCode(0b1010), tableFromCode(0b0100)];
    // #when
    const sentences = tables.map((table) => loadingGateFit(table).sentence);
    // #then
    expect(sentences).toEqual([
      "This module also opens the gate when only Sensor A sees a parcel.",
      "This module opens the gate when only Sensor B sees a parcel, and keeps it shut when both sensors do.",
    ]);
  });

  it("describes a gate that never opens and one that opens with no parcel", () => {
    // #given
    const tables = [tableFromCode(0b0000), tableFromCode(0b0111)];
    // #when
    const sentences = tables.map((table) => loadingGateFit(table).sentence);
    // #then
    expect(sentences).toEqual([
      "This module keeps the gate shut when both sensors see a parcel.",
      "This module opens the gate when no sensor or only one sensor sees a parcel, and keeps it shut when both sensors do.",
    ]);
  });

  it("matches only the AND table among all sixteen two-input functions", () => {
    // #given
    const codes = Array.from({ length: 16 }, (_, code) => code);
    // #when
    const matching = codes.filter(
      (code) => loadingGateFit(tableFromCode(code)).matches,
    );
    // #then
    expect(matching).toEqual([0b1000]);
  });
});

describe("parseModuleLink", () => {
  it("starts empty without a link or with a blank module key", () => {
    // #given
    const links = [params({}), params({ module: " " })];
    // #when
    const parsed = links.map(parseModuleLink);
    // #then
    expect(parsed).toEqual([{ kind: "none" }, { kind: "none" }]);
  });

  it("accepts a curated module key", () => {
    // #given
    const link = params({ module: "xor-tapeout-1" });
    // #when
    const parsed = parseModuleLink(link);
    // #then
    expect(parsed).toEqual({ kind: "curated", key: "xor-tapeout-1" });
  });

  it("refuses a key that is not curated, quoting it", () => {
    // #given
    const link = params({ module: "nand-9" });
    // #when
    const parsed = parseModuleLink(link);
    // #then
    expect(parsed).toEqual({
      kind: "invalid",
      message: 'GateQuest has no curated module called "nand-9".',
    });
  });

  it("treats a curated circuit's chain identity as that module", () => {
    // #given
    const link = params({
      cpu: "0x40dd85697dfbba97887c6dd058d2396edd83e826",
      id: "1",
    });
    // #when
    const parsed = parseModuleLink(link);
    // #then
    expect(parsed).toEqual({ kind: "curated", key: "and-gatesmith-1" });
  });

  it("checksums any other circuit and prefers it over a module key", () => {
    // #given
    const link = params({
      cpu: UNLISTED_CPU,
      id: "007",
      module: "xor-tapeout-1",
    });
    // #when
    const parsed = parseModuleLink(link);
    // #then
    expect(parsed).toEqual({
      kind: "circuit",
      cpu: UNLISTED_CPU,
      circuitId: "7",
    });
  });

  it("refuses a circuit link with a bad address, id or checksum", () => {
    // #given
    const links = [
      params({ cpu: "0x1234", id: "1" }),
      params({ cpu: UNLISTED_CPU, id: "0" }),
      params({ cpu: UNLISTED_CPU, id: "#1" }),
      params({ cpu: UNLISTED_CPU }),
      params({ cpu: "0x40DD85697dfBBa97887c6dD058d2396eDd83e826", id: "1" }),
    ];
    // #when
    const kinds = links.map((link) => parseModuleLink(link).kind);
    // #then
    expect(kinds).toEqual([
      "invalid",
      "invalid",
      "invalid",
      "invalid",
      "invalid",
    ]);
  });

  it("keys a link by what it asks for", () => {
    // #given
    const links = [
      { kind: "none" } as const,
      { kind: "curated", key: "or-cerebr-2" } as const,
      { kind: "circuit", cpu: UNLISTED_CPU, circuitId: "7" } as const,
    ];
    // #when
    const keys = links.map(moduleLinkKey);
    // #then
    expect(keys).toEqual([
      "none",
      "module:or-cerebr-2",
      `circuit:${UNLISTED_CPU}#7`,
    ]);
  });
});
