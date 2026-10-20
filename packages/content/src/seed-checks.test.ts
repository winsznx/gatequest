import { compile } from "@gatequest/logic";
import {
  type Address,
  type Bit,
  circuitsAbi,
  type Hex,
  PINNED_PROCESSOR_CODE_HASH,
  X_LAYER,
} from "@gatequest/tapeout";
import {
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionData,
  toFunctionSelector,
  toHex,
  zeroAddress,
} from "viem";
import { describe, expect, it } from "vitest";
import gatesmithFixture from "./fixtures/gatesmith-create-cpu.json" with {
  type: "json",
};
import traceFixture from "./fixtures/trace-parent-tapeout.json" with {
  type: "json",
};
import xorFixture from "./fixtures/xor-tapeout-cpu0.json" with { type: "json" };
import {
  GATEQUEST_PROCESSOR_NAME,
  GATEQUEST_PROCESSOR_SYMBOL,
} from "./gatequest";
import { gatequestSeedsSchema } from "./gatequest-schema";
import { MISSIONS } from "./missions";
import { getModule } from "./modules";
import {
  type CompositionFacts,
  type CompositionViews,
  checkComposition,
  checkProcessorCreation,
  type ProcessorFacts,
  type ProcessorViews,
  type SeedCheck,
  type SeedVerdict,
} from "./seed-checks";
import {
  circuitMints,
  cpuCreatedEvents,
  createCpuAbi,
  decodeCreateCpuCall,
  decodeTapeoutCall,
  parseReceipt,
  parseTransaction,
  RpcShapeError,
  tapedOutEvents,
} from "./seed-receipts";
import type { CuratedModule, Mission } from "./types";

/** The recorded mainnet reads; README.md in fixtures/ says where each came from. */
const XOR_FACTS = xorFixture.facts as CompositionFacts;
const TRACE_FACTS = traceFixture.facts as CompositionFacts;
const GATESMITH_FACTS = gatesmithFixture.facts as ProcessorFacts;

const CPU0 = getModule("xor-tapeout-1").cpu;

/**
 * Synthetic chain values for the passing cases: GateQuest's processor and seeded parents do not
 * exist yet. Netlists, REF targets, authors and tables come from the missions and the registry.
 */
const PROCESSOR: Address = "0x1111111111111111111111111111111111111111";
const TRANSISTORS: Address = "0x2222222222222222222222222222222222222222";
const SEEDER: Address = "0x3333333333333333333333333333333333333333";
const CREATE_TX: Hex = `0x${"c".repeat(64)}`;
const TAPEOUT_TX: Hex = `0x${"d".repeat(64)}`;
const CREATED_AT = 73_700_000;
const TAPED_OUT_AT = 73_700_100;
const PINNED_AT = 73_700_200;
const STORY =
  "Circuits that GateQuest learners publish by wiring together other people's published TapeOut circuits.";

function outcomes(verdict: SeedVerdict<unknown>): Record<string, string> {
  return Object.fromEntries(
    verdict.checks.map((check) => [check.id, check.outcome]),
  );
}

function failed(verdict: SeedVerdict<unknown>): SeedCheck["id"][] {
  return verdict.checks
    .filter((check) => check.outcome === "fail")
    .map((check) => check.id);
}

function mission(id: Mission["id"]): Mission {
  const found = MISSIONS.find((candidate) => candidate.id === id);
  if (found === undefined) throw new Error(`no mission ${id}`);
  return found;
}

interface RpcLog {
  address: Address;
  topics: Hex[];
  data: Hex;
}

function rpcReceipt(options: {
  hash: Hex;
  block: number;
  from: Address;
  to: Address;
  logs: RpcLog[];
  status?: Hex;
  removed?: boolean;
}): Record<string, unknown> {
  return {
    transactionHash: options.hash,
    status: options.status ?? "0x1",
    blockNumber: toHex(options.block),
    from: options.from.toLowerCase(),
    to: options.to.toLowerCase(),
    logs: options.logs.map((log, index) => ({
      ...log,
      address: log.address.toLowerCase(),
      logIndex: toHex(index),
      removed: options.removed ?? false,
    })),
  };
}

function rpcTransaction(options: {
  hash: Hex;
  from: Address;
  to: Address;
  input: Hex;
  value: bigint;
}): Record<string, unknown> {
  return {
    hash: options.hash,
    from: options.from.toLowerCase(),
    to: options.to.toLowerCase(),
    input: options.input,
    value: toHex(options.value),
  };
}

function topicsOf(topics: (Hex | Hex[] | null)[]): Hex[] {
  return topics.flatMap((topic) => (typeof topic === "string" ? [topic] : []));
}

function tapedOutLog(
  cpu: Address,
  circuitId: bigint,
  author: Address,
  gateCount: number,
): RpcLog {
  return {
    address: cpu,
    topics: topicsOf(
      encodeEventTopics({
        abi: circuitsAbi,
        eventName: "TapedOut",
        args: { circuitId, author },
      }),
    ),
    data: encodeAbiParameters(
      [{ type: "uint32" }, { type: "uint32" }],
      [gateCount, 0],
    ),
  };
}

function mintLog(cpu: Address, to: Address, tokenId: bigint): RpcLog {
  return {
    address: cpu,
    topics: topicsOf(
      encodeEventTopics({
        abi: circuitsAbi,
        eventName: "Transfer",
        args: { from: zeroAddress, to, tokenId },
      }),
    ),
    data: "0x",
  };
}

function view(module: CuratedModule): CompositionViews["children"][number] {
  return {
    cpu: module.cpu,
    circuitId: module.circuitId,
    isCpu: true,
    info: {
      nIn: module.nIn,
      nOut: module.nOut,
      nState: module.nState,
      gateCount: module.gateCount,
    },
    netlist: module.netlist,
  };
}

/** The half-adder mission's worked solution, taped out straight from SEEDER on PROCESSOR. */
function seededAdder(
  change: {
    author?: Address;
    status?: Hex;
    logs?: (logs: RpcLog[]) => RpcLog[];
    views?: (views: CompositionViews) => CompositionViews;
  } = {},
): CompositionFacts {
  const author = change.author ?? SEEDER;
  const compiled = compile(mission("half-adder").solution);
  if (!compiled.ok) throw new Error("the half adder does not compile");
  const xor = getModule("xor-tapeout-1");
  const and = getModule("and-gatesmith-1");
  const gateCount = xor.gateCount + and.gateCount;
  const logs = [
    mintLog(PROCESSOR, author, 2n),
    tapedOutLog(PROCESSOR, 2n, author, gateCount),
  ];
  const views: CompositionViews = {
    processorIsCpu: true,
    processorCodeHash: PINNED_PROCESSOR_CODE_HASH,
    circuitId: "2",
    info: { nIn: 2, nOut: 2, nState: 0, gateCount },
    netlist: compiled.bytes,
    owner: author,
    children: [view(xor), view(and)],
    evalRows: mission("half-adder").expected.map((row) => [...row]),
  };
  return {
    txHash: TAPEOUT_TX,
    receipt: rpcReceipt({
      hash: TAPEOUT_TX,
      block: TAPED_OUT_AT,
      from: author,
      to: PROCESSOR,
      logs: change.logs ? change.logs(logs) : logs,
      status: change.status,
    }),
    transaction: rpcTransaction({
      hash: TAPEOUT_TX,
      from: author,
      to: PROCESSOR,
      input: encodeFunctionData({
        abi: circuitsAbi,
        functionName: "tapeout",
        args: [compiled.bytes, 2, 2],
      }),
      value: 1_300_000_000_000_000n,
    }),
    processor: PROCESSOR,
    pinnedAtBlock: PINNED_AT,
    views: change.views ? change.views(views) : views,
  };
}

/** createCPU("GateQuest", "GQ", ...) sent from SEEDER, as the processor setup will send it. */
function createdProcessor(
  change: {
    name?: string;
    logs?: (logs: RpcLog[]) => RpcLog[];
    views?: (views: ProcessorViews) => ProcessorViews;
  } = {},
): ProcessorFacts {
  const name = change.name ?? GATEQUEST_PROCESSOR_NAME;
  const logs: RpcLog[] = [
    {
      address: X_LAYER.factory,
      topics: topicsOf(
        encodeEventTopics({
          abi: createCpuAbi,
          eventName: "CPUCreated",
          args: {
            circuits: PROCESSOR,
            transistors: TRANSISTORS,
            creator: SEEDER,
          },
        }),
      ),
      data: encodeAbiParameters(
        [{ type: "string" }, { type: "uint256" }, { type: "uint256" }],
        [name, 10_000n, 0n],
      ),
    },
  ];
  const { reference } = GATESMITH_FACTS.views ?? {};
  if (reference === undefined) throw new Error("fixture has no reference");
  const views: ProcessorViews = {
    cpuCountBefore: 380,
    cpuCountAfter: 381,
    cpuAt: [{ index: 380, circuits: PROCESSOR }],
    isCpu: true,
    circuits: {
      name,
      symbol: GATEQUEST_PROCESSOR_SYMBOL,
      transistors: TRANSISTORS,
      factory: X_LAYER.factory,
      codeHash: PINNED_PROCESSOR_CODE_HASH,
    },
    transistors: {
      circuits: PROCESSOR,
      creator: SEEDER,
      cpuName: name,
      cpuSymbol: GATEQUEST_PROCESSOR_SYMBOL,
      story: STORY,
      supplyCap: "10000",
      minted: "0",
      mintPrice: "0",
      codeHash: reference.codeHash,
    },
    reference,
  };
  return {
    txHash: CREATE_TX,
    receipt: rpcReceipt({
      hash: CREATE_TX,
      block: CREATED_AT,
      from: SEEDER,
      to: X_LAYER.factory,
      logs: change.logs ? change.logs(logs) : logs,
    }),
    transaction: rpcTransaction({
      hash: CREATE_TX,
      from: SEEDER,
      to: X_LAYER.factory,
      input: encodeFunctionData({
        abi: createCpuAbi,
        functionName: "createCPU",
        args: [name, GATEQUEST_PROCESSOR_SYMBOL, STORY, 10_000n, 0n],
      }),
      value: 6_600_000_000_000_000n,
    }),
    pinnedAtBlock: PINNED_AT,
    views: change.views ? change.views(views) : views,
  };
}

describe("parsing recorded mainnet answers", () => {
  it("reads the XOR tape-out's receipt", () => {
    // #when
    const receipt = parseReceipt(XOR_FACTS.receipt);

    // #then
    expect({
      succeeded: receipt.succeeded,
      blockNumber: receipt.blockNumber,
      from: receipt.from,
      to: receipt.to,
      logs: receipt.logs.length,
    }).toEqual({
      succeeded: true,
      blockNumber: getModule("xor-tapeout-1").author?.tapeoutBlock,
      from: getModule("xor-tapeout-1").author?.address,
      to: CPU0,
      logs: 3,
    });
  });

  it("finds the TapedOut event the registry pins for xor-tapeout-1", () => {
    // #given
    const xor = getModule("xor-tapeout-1");

    // #when
    const events = tapedOutEvents(parseReceipt(XOR_FACTS.receipt), CPU0);

    // #then
    expect(events).toEqual([
      {
        circuitId: BigInt(xor.circuitId),
        author: xor.author?.address,
        gateCount: xor.gateCount,
        nState: 0,
      },
    ]);
  });

  it("ignores events from any address but the processor asked about", () => {
    // #given
    const receipt = parseReceipt(XOR_FACTS.receipt);
    const transistors = receipt.logs[0]?.address ?? zeroAddress;

    // #when
    const events = [
      tapedOutEvents(receipt, transistors),
      tapedOutEvents(receipt, PROCESSOR),
    ];

    // #then
    expect(events).toEqual([[], []]);
  });

  it("finds the circuit token the processor minted to the author", () => {
    // #given
    const xor = getModule("xor-tapeout-1");

    // #when
    const mints = circuitMints(parseReceipt(XOR_FACTS.receipt), CPU0);

    // #then
    expect(mints).toEqual([{ to: xor.author?.address, tokenId: 1n }]);
  });

  it("decodes the tapeout call to the netlist the registry pins", () => {
    // #given
    const { input } = parseTransaction(XOR_FACTS.transaction);

    // #when
    const call = decodeTapeoutCall(input);

    // #then
    expect(call).toEqual({
      netlist: getModule("xor-tapeout-1").netlist,
      nIn: 2,
      nOut: 1,
    });
  });

  it("does not read a tapeout call as createCPU, or the other way round", () => {
    // #given
    const tapeout = parseTransaction(XOR_FACTS.transaction).input;
    const create = parseTransaction(GATESMITH_FACTS.transaction).input;

    // #when
    const decoded = [decodeCreateCpuCall(tapeout), decodeTapeoutCall(create)];

    // #then
    expect(decoded).toEqual([null, null]);
  });

  it("finds the CPUCreated that made GateSmith, the processor of and-gatesmith-1", () => {
    // #given
    const and = getModule("and-gatesmith-1");

    // #when
    const events = cpuCreatedEvents(
      parseReceipt(GATESMITH_FACTS.receipt),
      X_LAYER.factory,
    );

    // #then
    expect(events).toEqual([
      {
        circuits: and.cpu,
        transistors: GATESMITH_FACTS.views?.circuits.transistors,
        creator: and.author?.address,
        name: and.cpuName,
        supply: 10_000_000_000n,
        mintPrice: 50_000_000_000_000n,
      },
    ]);
  });

  it("decodes GateSmith's createCPU call", () => {
    // #given
    const { input } = parseTransaction(GATESMITH_FACTS.transaction);

    // #when
    const call = decodeCreateCpuCall(input);

    // #then
    expect(call).toEqual({
      name: "GateSmith",
      symbol: "GATE",
      story: GATESMITH_FACTS.views?.transistors.story,
      transistorSupply: 10_000_000_000n,
      mintPrice: 50_000_000_000_000n,
    });
  });

  it("knows createCPU by the selector the fork rehearsal called", () => {
    // #when
    const selector = toFunctionSelector(
      "createCPU(string,string,string,uint256,uint256)",
    );

    // #then
    expect([
      selector,
      parseTransaction(GATESMITH_FACTS.transaction).input.slice(0, 10),
    ]).toEqual(["0x47f9b5fd", "0x47f9b5fd"]);
  });

  it("leaves out logs the node marks as removed", () => {
    // #given
    const receipt = rpcReceipt({
      hash: TAPEOUT_TX,
      block: TAPED_OUT_AT,
      from: SEEDER,
      to: PROCESSOR,
      logs: [tapedOutLog(PROCESSOR, 2n, SEEDER, 6)],
      removed: true,
    });

    // #when
    const parsed = parseReceipt(receipt);

    // #then
    expect(parsed.logs).toEqual([]);
  });

  it.each([
    ["null", null],
    ["a receipt without logs", { ...xorFixture.facts.receipt, logs: null }],
    [
      "a status that is not a quantity",
      { ...xorFixture.facts.receipt, status: "success" },
    ],
    [
      "a sender that is not an address",
      { ...xorFixture.facts.receipt, from: "0x1234" },
    ],
  ])("refuses %s as a receipt", (_case, raw) => {
    // #when
    const parse = (): unknown => parseReceipt(raw);

    // #then
    expect(parse).toThrow(RpcShapeError);
  });
});

describe("checkComposition on recorded mainnet tape-outs", () => {
  it("passes the XOR's reads but refuses it as a parent: it has no REFs", () => {
    // #when
    const verdict = checkComposition(XOR_FACTS, null);

    // #then
    expect([outcomes(verdict), verdict.entry]).toEqual([
      {
        receipt: "pass",
        transaction: "pass",
        event: "pass",
        processor: "pass",
        readback: "pass",
        netlist: "fail",
        children: "fail",
        authors: "fail",
        "well-formed": "pass",
        evaluation: "pass",
        mission: "skipped",
      },
      null,
    ]);
  });

  it("passes TRACE's REF parent on X Layer but refuses it: a contract taped it out", () => {
    // #when
    const verdict = checkComposition(TRACE_FACTS, null);

    // #then
    expect([outcomes(verdict), verdict.entry]).toEqual([
      {
        receipt: "pass",
        transaction: "fail",
        event: "fail",
        processor: "pass",
        readback: "pass",
        netlist: "pass",
        children: "pass",
        authors: "pass",
        "well-formed": "pass",
        evaluation: "pass",
        mission: "skipped",
      },
      null,
    ]);
  });

  it("reads TapedOut only from the processor it is asked about", () => {
    // #given
    const elsewhere = { ...XOR_FACTS, processor: PROCESSOR };

    // #when
    const verdict = checkComposition(elsewhere, null);

    // #then
    expect(failed(verdict)).toEqual(["transaction", "event"]);
  });
});

describe("checkProcessorCreation on a recorded mainnet createCPU", () => {
  it("passes GateSmith as a genuine processor but refuses it as GateQuest's", () => {
    // #when
    const verdict = checkProcessorCreation(GATESMITH_FACTS);

    // #then
    expect([outcomes(verdict), verdict.entry]).toEqual([
      {
        receipt: "pass",
        transaction: "pass",
        event: "pass",
        registration: "pass",
        code: "pass",
        wiring: "pass",
        terms: "pass",
        identity: "fail",
      },
      null,
    ]);
  });

  it("finds GateSmith at the processor index the registry pins", () => {
    // #when
    const registration = checkProcessorCreation(GATESMITH_FACTS).checks.find(
      (check) => check.id === "registration",
    );

    // #then
    expect(registration?.detail).toContain(
      `cpuAt(${getModule("and-gatesmith-1").cpuIndex})`,
    );
  });
});

describe("checkProcessorCreation on GateQuest's createCPU", () => {
  it("pins the processor when every check passes", () => {
    // #when
    const verdict = checkProcessorCreation(createdProcessor());

    // #then
    expect([failed(verdict), verdict.entry]).toEqual([
      [],
      {
        cpu: PROCESSOR,
        transistors: TRANSISTORS,
        cpuIndex: 380,
        name: GATEQUEST_PROCESSOR_NAME,
        symbol: GATEQUEST_PROCESSOR_SYMBOL,
        creator: SEEDER,
        createdAtBlock: CREATED_AT,
        createTx: CREATE_TX,
        pinnedAtBlock: PINNED_AT,
      },
    ]);
  });

  it("notes the reported listing rule as unverified", () => {
    // #when
    const { notes } = checkProcessorCreation(createdProcessor());

    // #then
    expect(notes.some((note) => note.includes("has not verified"))).toBe(true);
  });

  it.each([
    [
      "another name",
      createdProcessor({ name: "GateQuest Fork Rehearsal" }),
      ["identity"],
    ],
    [
      "a factory that does not list it",
      createdProcessor({ views: (views) => ({ ...views, isCpu: false }) }),
      ["registration"],
    ],
    [
      "code that is not the reviewed processor proxy",
      createdProcessor({
        views: (views) => ({
          ...views,
          circuits: { ...views.circuits, codeHash: `0x${"0".repeat(64)}` },
        }),
      }),
      ["code"],
    ],
    [
      "a transistors contract whose code is not the reviewed proxy",
      createdProcessor({
        views: (views) => ({
          ...views,
          transistors: {
            ...views.transistors,
            codeHash: `0x${"0".repeat(64)}`,
          },
        }),
      }),
      ["code"],
    ],
    [
      "a transistors contract that points elsewhere",
      createdProcessor({
        views: (views) => ({
          ...views,
          transistors: { ...views.transistors, circuits: SEEDER },
        }),
      }),
      ["wiring"],
    ],
    [
      "a second CPUCreated",
      createdProcessor({ logs: (logs) => [...logs, ...logs] }),
      ["event"],
    ],
  ])("refuses a processor with %s", (_case, facts, ids) => {
    // #when
    const verdict = checkProcessorCreation(facts);

    // #then
    expect([failed(verdict), verdict.entry]).toEqual([ids, null]);
  });

  it("ignores a look-alike CPUCreated from another address", () => {
    // #given
    const facts = createdProcessor({
      logs: (logs) => [
        ...logs.map((log) => ({ ...log, address: TRANSISTORS })),
        ...logs,
      ],
    });

    // #when
    const verdict = checkProcessorCreation(facts);

    // #then
    expect(failed(verdict)).toEqual([]);
  });
});

describe("checkComposition on a seeded half adder", () => {
  it("pins the parent when every check passes", () => {
    // #given
    const xor = getModule("xor-tapeout-1");
    const and = getModule("and-gatesmith-1");

    // #when
    const verdict = checkComposition(seededAdder(), "two-author-half-adder");

    // #then
    expect([failed(verdict), verdict.entry]).toEqual([
      [],
      {
        key: "two-author-half-adder",
        missionId: "half-adder",
        cpu: PROCESSOR,
        circuitId: "2",
        nIn: 2,
        nOut: 2,
        netlist: seededAdder().views?.netlist,
        refs: [xor, and].map((module) => ({
          cpu: module.cpu,
          circuitId: module.circuitId,
          moduleKey: module.key,
          author: module.author?.address,
        })),
        author: SEEDER,
        tapeoutBlock: TAPED_OUT_AT,
        tapeoutTx: TAPEOUT_TX,
        truthTable: mission("half-adder").expected,
        pinnedAtBlock: PINNED_AT,
      },
    ]);
  });

  it("produces entries the seeds schema accepts", () => {
    // #given
    const processor = checkProcessorCreation(createdProcessor()).entry;
    const parent = checkComposition(seededAdder(), "two-author-half-adder");

    // #when
    const result = gatequestSeedsSchema.safeParse({
      format: "gatequest-seeds/1",
      processor,
      compositions: [parent.entry],
    });

    // #then
    expect(result.success).toBe(true);
  });

  it("notes that the parent is the mission's worked solution", () => {
    // #when
    const { notes } = checkComposition(seededAdder(), "two-author-half-adder");

    // #then
    expect(notes).toContain(
      "The netlist is the half-adder mission's worked solution, byte for byte.",
    );
  });

  it("leaves the entry out of a dry run that names no mission", () => {
    // #when
    const verdict = checkComposition(seededAdder(), null);

    // #then
    expect([outcomes(verdict).mission, failed(verdict), verdict.entry]).toEqual(
      ["skipped", [], null],
    );
  });

  it.each([
    [
      "the key of another mission",
      seededAdder(),
      "press-interlock",
      ["mission"],
    ],
    [
      "a seeding wallet that authored a module it reuses",
      seededAdder({ author: getModule("and-gatesmith-1").author?.address }),
      "two-author-half-adder",
      ["authors"],
    ],
    [
      "a row X Layer evaluates differently",
      seededAdder({
        views: (views) => ({
          ...views,
          evalRows: views.evalRows.map((row, index): Bit[] =>
            index === 3 ? [1, 1] : row,
          ),
        }),
      }),
      "two-author-half-adder",
      ["evaluation", "mission"],
    ],
    [
      "a child whose netlist is not the one the registry pins",
      seededAdder({
        views: (views) => ({
          ...views,
          children: views.children.map((child, index) =>
            index === 1 ? { ...child, netlist: "0x00000002000003" } : child,
          ),
        }),
      }),
      "two-author-half-adder",
      ["children"],
    ],
    [
      "a child on a processor the factory does not list",
      seededAdder({
        views: (views) => ({
          ...views,
          children: views.children.map((child) => ({
            ...child,
            isCpu: false,
          })),
        }),
      }),
      "two-author-half-adder",
      ["children"],
    ],
    [
      "a netlist read back that differs from the call",
      seededAdder({
        views: (views) => ({
          ...views,
          netlist: `${views.netlist}00000002000003`,
        }),
      }),
      "two-author-half-adder",
      ["readback", "netlist", "well-formed", "evaluation"],
    ],
    [
      "a second TapedOut",
      seededAdder({ logs: (logs) => [...logs, ...logs] }),
      "two-author-half-adder",
      ["event"],
    ],
    [
      "no circuit minted to the author",
      seededAdder({ logs: (logs) => logs.slice(1) }),
      "two-author-half-adder",
      ["event"],
    ],
  ] as const)("refuses a parent with %s", (_case, facts, key, ids) => {
    // #when
    const verdict = checkComposition(facts, key);

    // #then
    expect([failed(verdict), verdict.entry]).toEqual([ids, null]);
  });

  it("ignores a look-alike TapedOut from another address", () => {
    // #given
    const facts = seededAdder({
      logs: (logs) => [tapedOutLog(TRANSISTORS, 2n, SEEDER, 6), ...logs],
    });

    // #when
    const verdict = checkComposition(facts, "two-author-half-adder");

    // #then
    expect(failed(verdict)).toEqual([]);
  });

  it("refuses a reverted tape-out without reading further", () => {
    // #given
    const facts = seededAdder({ status: "0x0" });

    // #when
    const verdict = checkComposition(facts, "two-author-half-adder");

    // #then
    expect([outcomes(verdict), verdict.entry]).toEqual([
      { receipt: "fail" },
      null,
    ]);
  });

  it("refuses an answer that is not a receipt, without throwing", () => {
    // #given
    const facts = { ...seededAdder(), receipt: { status: "0x1" } };

    // #when
    const verdict = checkComposition(facts, "two-author-half-adder");

    // #then
    expect(failed(verdict)).toEqual(["receipt"]);
  });
});
