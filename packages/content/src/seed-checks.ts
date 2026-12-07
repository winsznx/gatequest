/**
 * What scripts/pin-seeds.mjs checks before it pins the GateQuest processor or a seeded parent.
 * The script reads X Layer; these functions decide on what it read, from the raw receipt and
 * transaction (parsed by seed-receipts.ts) and the views it read at its pinned block. They read
 * nothing themselves, so tests run them on recorded mainnet answers. The app never imports this
 * file.
 */
import { CIRCUIT_LIMITS, compile } from "@gatequest/logic";
import {
  type Address,
  type Bit,
  type CircuitInfo,
  checkNetlist,
  circuitStats,
  decodeNetlist,
  type Element,
  EvaluationError,
  type Hex,
  NetlistError,
  PINNED_PROCESSOR_CODE_HASH,
  PINNED_TRANSISTORS_PROXY_CODE_HASH,
  truthTable,
  X_LAYER,
} from "@gatequest/tapeout";
import { getAddress } from "viem";
import { chainKey, sameAddress, sameHex } from "./chain-key";
import {
  GATEQUEST_PROCESSOR_NAME,
  GATEQUEST_PROCESSOR_SYMBOL,
} from "./gatequest";
import { hexToBytes } from "./hex";
import { MISSIONS } from "./missions";
import { CURATED_MODULES, resolveCuratedCircuit } from "./modules";
import {
  circuitMints,
  cpuCreatedEvents,
  decodeCreateCpuCall,
  decodeTapeoutCall,
  parseReceipt,
  parseTransaction,
  RpcShapeError,
  type SeedReceipt,
  type SeedTransaction,
  tapedOutEvents,
} from "./seed-receipts";
import type {
  CuratedModule,
  GateQuestProcessor,
  Mission,
  SeededComposition,
  SeededCompositionKey,
  SeededCompositionRef,
} from "./types";

export type SeedCheckId =
  | "receipt"
  | "transaction"
  | "event"
  | "registration"
  | "code"
  | "wiring"
  | "terms"
  | "identity"
  | "processor"
  | "readback"
  | "netlist"
  | "children"
  | "authors"
  | "well-formed"
  | "evaluation"
  | "mission";

export interface SeedCheck {
  id: SeedCheckId;
  outcome: "pass" | "fail" | "skipped";
  /** What was compared and what X Layer returned, or why it was not compared. */
  detail: string;
}

/** The checks in the order they ran, facts worth printing that decide nothing, and the entry. */
export interface SeedVerdict<T> {
  checks: SeedCheck[];
  notes: string[];
  /** What to pin; null unless every check passed. */
  entry: T | null;
}

/** What pin-seeds.mjs read for a --processor-tx. */
export interface ProcessorFacts {
  txHash: Hex;
  /** eth_getTransactionReceipt, as the node answered it. */
  receipt: unknown;
  /** eth_getTransactionByHash, as the node answered it. */
  transaction: unknown;
  pinnedAtBlock: number;
  /** Reads about the processor the receipt's CPUCreated names; null when it names no single one. */
  views: ProcessorViews | null;
}

export interface ProcessorViews {
  /** factory.cpuCount() at the block before the receipt's block, and at the receipt's block. */
  cpuCountBefore: number;
  cpuCountAfter: number;
  /** factory.cpuAt(i) at the pinned block, for each index the receipt's block added. */
  cpuAt: { index: number; circuits: Address }[];
  /** The rest is read at the pinned block. */
  isCpu: boolean;
  circuits: {
    name: string;
    symbol: string;
    transistors: Address;
    factory: Address;
    codeHash: Hex;
  };
  transistors: {
    circuits: Address;
    creator: Address;
    cpuName: string;
    cpuSymbol: string;
    story: string;
    /** Decimal strings. */
    supplyCap: string;
    minted: string;
    mintPrice: string;
    codeHash: Hex;
  };
  /**
   * factory.cpuAt(0) and its transistors contract, read for the record beside the check, which
   * holds the new transistors contract to PINNED_TRANSISTORS_PROXY_CODE_HASH.
   */
  reference: { cpu: Address; transistors: Address; codeHash: Hex };
}

/** What pin-seeds.mjs read for a --tapeout-tx. */
export interface CompositionFacts {
  txHash: Hex;
  receipt: unknown;
  transaction: unknown;
  /** The processor the circuit must be taped out on: the seed host (GateQuest processor, or CPU #0 while none is pinned). */
  processor: Address;
  pinnedAtBlock: number;
  /** Reads about the circuit the receipt's TapedOut names; null when it names no single one. */
  views: CompositionViews | null;
}

/** Read at the pinned block. */
export interface CompositionViews {
  processorIsCpu: boolean;
  processorCodeHash: Hex;
  circuitId: string;
  info: CircuitInfo;
  /** netlist(circuitId) bytes. */
  netlist: Hex;
  owner: Address;
  /** One per distinct REF target of the netlist, in the order they first appear. */
  children: ChildView[];
  /** eval(circuitId, row) for every input row in order; [] when the circuit was not evaluated. */
  evalRows: Bit[][];
}

export interface ChildView {
  cpu: Address;
  /** Decimal string. */
  circuitId: string;
  isCpu: boolean;
  /** circuitInfo and netlist of the child; null when the processor did not answer them. */
  info: CircuitInfo | null;
  netlist: Hex | null;
}

// ------------------------------------------------------------------------- the processor

/**
 * Whether the transaction created a TapeOut processor named and labelled as the user chose for
 * GateQuest, registered with the factory and running the reviewed processor proxy, and the entry
 * to pin when it did.
 */
export function checkProcessorCreation(
  facts: ProcessorFacts,
): SeedVerdict<GateQuestProcessor> {
  const checks: SeedCheck[] = [];
  const notes: string[] = [];
  const mined = readMined(facts, checks);
  if (mined === null) return { checks, notes, entry: null };
  const { receipt, transaction } = mined;

  const call = decodeCreateCpuCall(transaction.input);
  checks.push(
    verdict(
      "transaction",
      [
        sameAddress(transaction.to, X_LAYER.factory)
          ? null
          : `it was sent to ${transaction.to ?? "no address"}, not to the TapeOut factory ${X_LAYER.factory}`,
        call === null ? "its calldata is not a createCPU call" : null,
      ],
      `${transaction.from} called createCPU on the TapeOut factory ${X_LAYER.factory}.`,
    ),
  );

  const events = cpuCreatedEvents(receipt, X_LAYER.factory);
  const [event] = events;
  checks.push(
    verdict(
      "event",
      event === undefined || events.length > 1
        ? [
            `the factory emitted ${events.length} CPUCreated events where one was expected`,
          ]
        : [
            sameAddress(event.creator, transaction.from)
              ? null
              : `CPUCreated names ${event.creator} as the creator, not the sender ${transaction.from}`,
            call === null || event.name === call.name
              ? null
              : `CPUCreated names "${event.name}", but the call asked for "${call.name}"`,
            call === null || event.supply === call.transistorSupply
              ? null
              : `CPUCreated reports a supply of ${event.supply}, but the call asked for ${call.transistorSupply}`,
            call === null || event.mintPrice === call.mintPrice
              ? null
              : `CPUCreated reports a mint price of ${event.mintPrice}, but the call asked for ${call.mintPrice}`,
          ],
      event === undefined
        ? ""
        : `The factory emitted CPUCreated: processor ${event.circuits}, transistors ${event.transistors}, creator ${event.creator}.`,
    ),
  );

  const { views } = facts;
  if (event === undefined || events.length > 1 || views === null) {
    for (const id of [
      "registration",
      "code",
      "wiring",
      "terms",
      "identity",
    ] as const) {
      checks.push(skipped(id, "no single processor to read"));
    }
    return { checks, notes, entry: null };
  }

  const listed = views.cpuAt.filter((entry) =>
    sameAddress(entry.circuits, event.circuits),
  );
  const [index] = listed;
  checks.push(
    verdict(
      "registration",
      [
        views.isCpu
          ? null
          : `factory.isCPU(${event.circuits}) is false at block ${facts.pinnedAtBlock}`,
        facts.pinnedAtBlock >= receipt.blockNumber
          ? null
          : `the pinned block ${facts.pinnedAtBlock} comes before the receipt's block ${receipt.blockNumber}`,
        views.cpuCountAfter > views.cpuCountBefore
          ? null
          : `factory.cpuCount() stayed at ${views.cpuCountBefore} in block ${receipt.blockNumber}`,
        listed.length === 1
          ? null
          : `factory.cpuAt lists the processor ${listed.length} times among the indexes block ${receipt.blockNumber} added`,
      ],
      index === undefined
        ? ""
        : `At block ${facts.pinnedAtBlock} the factory lists the processor (isCPU true) as cpuAt(${index.index}).`,
    ),
  );

  checks.push(
    verdict(
      "code",
      [
        sameHex(views.circuits.codeHash, PINNED_PROCESSOR_CODE_HASH)
          ? null
          : `the processor's code hash is ${views.circuits.codeHash}, not the reviewed processor proxy's ${PINNED_PROCESSOR_CODE_HASH}`,
        sameHex(views.transistors.codeHash, PINNED_TRANSISTORS_PROXY_CODE_HASH)
          ? null
          : `its transistors contract has code hash ${views.transistors.codeHash}, not the reviewed transistors proxy's ${PINNED_TRANSISTORS_PROXY_CODE_HASH}`,
      ],
      `At block ${facts.pinnedAtBlock} the processor runs the reviewed processor proxy (code hash ${PINNED_PROCESSOR_CODE_HASH}), and its transistors contract the reviewed transistors proxy (code hash ${PINNED_TRANSISTORS_PROXY_CODE_HASH}).`,
    ),
  );

  checks.push(
    verdict(
      "wiring",
      [
        sameAddress(views.circuits.transistors, event.transistors)
          ? null
          : `the processor's transistors() is ${views.circuits.transistors}, not ${event.transistors}`,
        sameAddress(views.transistors.circuits, event.circuits)
          ? null
          : `the transistors contract's circuits() is ${views.transistors.circuits}, not ${event.circuits}`,
        sameAddress(views.circuits.factory, X_LAYER.factory)
          ? null
          : `the processor's factory() is ${views.circuits.factory}, not ${X_LAYER.factory}`,
        sameAddress(views.transistors.creator, event.creator)
          ? null
          : `the transistors contract's creator() is ${views.transistors.creator}, not ${event.creator}`,
      ],
      "The processor and its transistors contract point at each other, at the TapeOut factory and at the creator.",
    ),
  );

  const symbol = call?.symbol ?? views.circuits.symbol;
  checks.push(
    verdict(
      "terms",
      [
        views.circuits.name === event.name &&
        views.transistors.cpuName === event.name
          ? null
          : `name() is "${views.circuits.name}" and cpuName() "${views.transistors.cpuName}", where CPUCreated says "${event.name}"`,
        views.circuits.symbol === symbol &&
        views.transistors.cpuSymbol === symbol
          ? null
          : `symbol() is "${views.circuits.symbol}" and cpuSymbol() "${views.transistors.cpuSymbol}", where the call asked for "${symbol}"`,
        views.transistors.supplyCap === event.supply.toString()
          ? null
          : `supplyCap() is ${views.transistors.supplyCap}, where CPUCreated says ${event.supply}`,
        views.transistors.mintPrice === event.mintPrice.toString()
          ? null
          : `mintPrice() is ${views.transistors.mintPrice}, where CPUCreated says ${event.mintPrice}`,
      ],
      `The processor reads "${views.circuits.name}" (${views.circuits.symbol}), with a supply of ${views.transistors.supplyCap} transistors at ${views.transistors.mintPrice} wei each.`,
    ),
  );

  checks.push(
    verdict(
      "identity",
      [
        views.circuits.name === GATEQUEST_PROCESSOR_NAME
          ? null
          : `it is named "${views.circuits.name}", not "${GATEQUEST_PROCESSOR_NAME}"`,
        views.circuits.symbol === GATEQUEST_PROCESSOR_SYMBOL
          ? null
          : `its symbol is "${views.circuits.symbol}", not "${GATEQUEST_PROCESSOR_SYMBOL}"`,
      ],
      `It carries the name and symbol chosen for GateQuest: "${GATEQUEST_PROCESSOR_NAME}", "${GATEQUEST_PROCESSOR_SYMBOL}".`,
    ),
  );

  notes.push(
    `Its story reads ${JSON.stringify(views.transistors.story)}`,
    `${views.transistors.minted} of ${views.transistors.supplyCap} transistors minted at block ${facts.pinnedAtBlock}. TapeOut's app reportedly lists an X Layer processor only once its supplyCap is at least 10000 and minted at least 1; that rule comes from a reading of TapeOut's client and GateQuest has not verified it.`,
  );

  return {
    checks,
    notes,
    entry:
      allPassed(checks) && index !== undefined
        ? {
            cpu: event.circuits,
            transistors: event.transistors,
            cpuIndex: index.index,
            name: views.circuits.name,
            symbol: views.circuits.symbol,
            creator: event.creator,
            createdAtBlock: receipt.blockNumber,
            createTx: receipt.transactionHash,
            pinnedAtBlock: facts.pinnedAtBlock,
          }
        : null,
  };
}

// ----------------------------------------------------------------------- a seeded parent

/**
 * Whether the transaction taped out, on the seed host and straight from the seeding
 * wallet, a REF-only parent of curated modules by other authors whose every row X Layer evaluated
 * as the local TAP-02 evaluator does; and with a key, whether it is that mission's parent. The
 * entry needs the key.
 */
export function checkComposition(
  facts: CompositionFacts,
  key: SeededCompositionKey | null,
): SeedVerdict<SeededComposition> {
  const checks: SeedCheck[] = [];
  const notes: string[] = [];
  const mined = readMined(facts, checks);
  if (mined === null) return { checks, notes, entry: null };
  const { receipt, transaction } = mined;
  const { processor, pinnedAtBlock } = facts;

  const call = decodeTapeoutCall(transaction.input);
  checks.push(
    verdict(
      "transaction",
      [
        sameAddress(transaction.to, processor)
          ? null
          : `it was sent to ${transaction.to ?? "no address"}, not to the processor ${processor}`,
        call === null ? "its calldata is not a tapeout call" : null,
      ],
      `${transaction.from} called tapeout on the processor ${processor}.`,
    ),
  );

  const events = tapedOutEvents(receipt, processor);
  const [event] = events;
  const minted =
    event !== undefined &&
    circuitMints(receipt, processor).some(
      (mint) =>
        mint.tokenId === event.circuitId && sameAddress(mint.to, event.author),
    );
  checks.push(
    verdict(
      "event",
      event === undefined || events.length > 1
        ? [
            `the processor emitted ${events.length} TapedOut events where one was expected`,
          ]
        : [
            sameAddress(event.author, transaction.from)
              ? null
              : `TapedOut names ${event.author} as the author, not the sender ${transaction.from}`,
            minted
              ? null
              : `the processor did not mint circuit #${event.circuitId} to ${event.author}`,
          ],
      event === undefined
        ? ""
        : `The processor emitted TapedOut for circuit #${event.circuitId} by ${event.author} and minted it to that address.`,
    ),
  );

  const { views } = facts;
  if (event === undefined || events.length > 1 || views === null) {
    for (const id of [
      "processor",
      "readback",
      "netlist",
      "children",
      "authors",
      "well-formed",
      "evaluation",
      "mission",
    ] as const) {
      checks.push(skipped(id, "no single circuit to read"));
    }
    return { checks, notes, entry: null };
  }

  checks.push(
    verdict(
      "processor",
      [
        views.processorIsCpu
          ? null
          : `factory.isCPU(${processor}) is false at block ${pinnedAtBlock}`,
        sameHex(views.processorCodeHash, PINNED_PROCESSOR_CODE_HASH)
          ? null
          : `the processor's code hash is ${views.processorCodeHash}, not the reviewed processor proxy's ${PINNED_PROCESSOR_CODE_HASH}`,
        pinnedAtBlock >= receipt.blockNumber
          ? null
          : `the pinned block ${pinnedAtBlock} comes before the receipt's block ${receipt.blockNumber}`,
      ],
      `At block ${pinnedAtBlock} the factory lists the processor, and it runs the reviewed processor proxy.`,
    ),
  );

  const { info } = views;
  checks.push(
    verdict(
      "readback",
      [
        views.circuitId === event.circuitId.toString()
          ? null
          : `the reads are of circuit #${views.circuitId}, not #${event.circuitId}`,
        call === null || sameHex(views.netlist, call.netlist)
          ? null
          : `netlist(${views.circuitId}) is not the bytes the tapeout call carried`,
        call === null || (info.nIn === call.nIn && info.nOut === call.nOut)
          ? null
          : `circuitInfo has ${info.nIn} inputs and ${info.nOut} outputs, where the call declared ${call.nIn} and ${call.nOut}`,
        info.gateCount === event.gateCount && info.nState === event.nState
          ? null
          : `circuitInfo reports gateCount ${info.gateCount} and nState ${info.nState}, where TapedOut says ${event.gateCount} and ${event.nState}`,
        info.nState === 0
          ? null
          : `the circuit keeps ${info.nState} state bits, and eval only runs circuits without state`,
      ],
      `At block ${pinnedAtBlock}, netlist(${views.circuitId}) is the ${byteLength(views.netlist)} bytes the call carried, and circuitInfo is (nIn ${info.nIn}, nOut ${info.nOut}, nState ${info.nState}, gateCount ${info.gateCount}).`,
    ),
  );

  const elements = decodeElements(views.netlist, info.nIn);
  const targets = elements.ok ? distinctTargets(elements.value) : [];
  checks.push(
    verdict(
      "netlist",
      elements.ok
        ? [
            targets.length > 0 ? null : "it REFs no circuit",
            elements.value.every((element) => element.op === "REF")
              ? null
              : "it holds NAND or LATCH records, so it is not REF-only",
          ]
        : [`it does not decode: ${elements.error}`],
      `It decodes to ${counted(elements.ok ? elements.value.length : 0, "REF record")} to ${counted(targets.length, "distinct circuit")}.`,
    ),
  );

  const modules = targets.map((target) =>
    CURATED_MODULES.find(
      (module) =>
        chainKey(module.cpu, module.circuitId) ===
        chainKey(target.cpu, target.circuitId),
    ),
  );
  checks.push(
    verdict(
      "children",
      childProblems(targets, modules, views.children, pinnedAtBlock),
      `Every REF target is a curated module (${curatedKeys(modules).join(", ")}) whose processor the factory lists, with the netlist and circuitInfo the registry pins.`,
    ),
  );

  checks.push(
    verdict(
      "authors",
      modules.length === 0
        ? ["there is no reused module to credit"]
        : modules.map((module) => {
            if (module === undefined) return null;
            if (module.author === null) {
              return `${module.key} has no pinned TapedOut author, so its author cannot be credited`;
            }
            return sameAddress(module.author.address, event.author)
              ? `${module.key} was taped out by the parent's own author ${event.author}`
              : null;
          }),
      `Every module the parent reuses was taped out by an address other than ${event.author}: ${modules
        .map((module) => module?.author?.address ?? "?")
        .join(", ")}.`,
    ),
  );

  const local = localEvaluation(
    elements.ok ? elements.value : null,
    info,
    modules,
  );
  checks.push(local.check);

  const rows = 2 ** info.nIn;
  checks.push(
    local.table === null
      ? skipped("evaluation", "the netlist was not evaluated locally")
      : verdict(
          "evaluation",
          [
            views.evalRows.length === rows
              ? null
              : `X Layer evaluated ${counted(views.evalRows.length, "row")}, where ${info.nIn} inputs need ${rows}`,
            ...views.evalRows.map((row, index) =>
              sameBits(row, local.table?.[index])
                ? null
                : `for input row ${index} X Layer gave [${row.join(", ")}] where the local TAP-02 evaluator gives [${local.table?.[index]?.join(", ")}]`,
            ),
          ],
          `X Layer evaluated all ${rows} rows at block ${pinnedAtBlock}, and every one matches the local TAP-02 evaluator.`,
        ),
  );

  const mission = key === null ? null : seedingMission(key);
  if (key === null) {
    checks.push(skipped("mission", "no --key names the mission"));
  } else {
    checks.push(missionCheck(key, mission, views.evalRows, modules));
  }

  if (mission !== null) {
    const solution = solutionBytes(mission);
    notes.push(
      solution !== null && sameHex(solution, views.netlist)
        ? `The netlist is the ${mission.id} mission's worked solution, byte for byte.`
        : `The netlist is not byte for byte the ${mission.id} mission's worked solution; its truth table and modules are what count.`,
    );
  }
  if (!sameAddress(views.owner, event.author)) {
    notes.push(
      `Circuit #${views.circuitId} now belongs to ${views.owner}; circuits are transferable, and the author stays ${event.author}.`,
    );
  }

  const refs = targets.flatMap((target, index): SeededCompositionRef[] => {
    const module = modules[index];
    return module?.author
      ? [
          {
            cpu: module.cpu,
            circuitId: target.circuitId,
            moduleKey: module.key,
            author: module.author.address,
          },
        ]
      : [];
  });
  return {
    checks,
    notes,
    entry:
      allPassed(checks) && key !== null && mission !== null
        ? {
            key,
            missionId: mission.id,
            cpu: getAddress(processor),
            circuitId: views.circuitId,
            nIn: info.nIn,
            nOut: info.nOut,
            netlist: views.netlist,
            refs,
            author: event.author,
            tapeoutBlock: receipt.blockNumber,
            tapeoutTx: receipt.transactionHash,
            truthTable: views.evalRows.map((row) => [...row]),
            pinnedAtBlock,
          }
        : null,
  };
}

/** The mission whose seeded parent `key` names, or null. */
export function seedingMission(key: SeededCompositionKey): Mission | null {
  return (
    MISSIONS.find((mission) => mission.seeded?.compositionKey === key) ?? null
  );
}

function missionCheck(
  key: SeededCompositionKey,
  mission: Mission | null,
  evalRows: readonly (readonly Bit[])[],
  modules: readonly (CuratedModule | undefined)[],
): SeedCheck {
  if (mission === null) {
    return verdict("mission", [`no mission seeds "${key}"`], "");
  }
  const reused = new Set(curatedKeys(modules));
  const wanted = new Set(mission.composition?.moduleKeys ?? []);
  return verdict(
    "mission",
    [
      JSON.stringify(evalRows) === JSON.stringify(mission.expected)
        ? null
        : `X Layer's truth table is not the ${mission.id} mission's expected table`,
      reused.size === wanted.size && [...reused].every((k) => wanted.has(k))
        ? null
        : `it reuses ${[...reused].join(", ") || "no curated module"}, where the ${mission.id} mission's composition is ${[...wanted].join(", ")}`,
    ],
    `It is the ${mission.id} mission's parent: its truth table is the mission's, and it reuses exactly ${[...wanted].join(" and ")}.`,
  );
}

function childProblems(
  targets: readonly { cpu: Address; circuitId: string }[],
  modules: readonly (CuratedModule | undefined)[],
  children: readonly ChildView[],
  pinnedAtBlock: number,
): (string | null)[] {
  if (targets.length === 0) return ["there are no REF targets to check"];
  return targets.flatMap((target, index) => {
    const label = `${target.cpu} #${target.circuitId}`;
    const module = modules[index];
    if (module === undefined) {
      return [
        `${label} is not a curated module, so it cannot be checked or credited`,
      ];
    }
    const child = children.find(
      (candidate) =>
        chainKey(candidate.cpu, candidate.circuitId) ===
        chainKey(target.cpu, target.circuitId),
    );
    if (child === undefined) return [`${label} (${module.key}) was not read`];
    return [
      child.isCpu
        ? null
        : `factory.isCPU(${child.cpu}) is false at block ${pinnedAtBlock}`,
      child.netlist !== null && sameHex(child.netlist, module.netlist)
        ? null
        : `netlist(${target.circuitId}) on ${child.cpu} is not the netlist the registry pins for ${module.key}`,
      child.info !== null &&
      child.info.nIn === module.nIn &&
      child.info.nOut === module.nOut &&
      child.info.nState === module.nState &&
      child.info.gateCount === module.gateCount
        ? null
        : `circuitInfo of ${label} is not the one the registry pins for ${module.key}`,
    ];
  });
}

/**
 * The parent's local TAP-02 truth table over the curated netlists, after checking that TapeOut
 * would take the netlist and that it flattens to circuitInfo's gate count and state.
 */
function localEvaluation(
  elements: Element[] | null,
  info: CircuitInfo,
  modules: readonly (CuratedModule | undefined)[],
): { check: SeedCheck; table: Bit[][] | null } {
  if (elements === null || modules.some((module) => module === undefined)) {
    return {
      check: skipped(
        "well-formed",
        "the netlist does not decode to REFs of curated modules",
      ),
      table: null,
    };
  }
  if (info.nIn > CIRCUIT_LIMITS.inputs) {
    return {
      check: verdict(
        "well-formed",
        [
          `it has ${info.nIn} inputs, and a seeded parent has at most ${CIRCUIT_LIMITS.inputs} so that every row is evaluated`,
        ],
        "",
      ),
      table: null,
    };
  }
  const netlist = { nIn: info.nIn, nOut: info.nOut, elements };
  const issues = checkNetlist(netlist, resolveCuratedCircuit);
  if (issues.length > 0) {
    return {
      check: verdict(
        "well-formed",
        issues.map((issue) => `TapeOut would reject it: ${issue.message}`),
        "",
      ),
      table: null,
    };
  }
  try {
    const stats = circuitStats(netlist, resolveCuratedCircuit);
    const table = truthTable(netlist, resolveCuratedCircuit);
    return {
      check: verdict(
        "well-formed",
        [
          stats.gateCount === info.gateCount && stats.nState === info.nState
            ? null
            : `it flattens to gateCount ${stats.gateCount} and nState ${stats.nState}, where circuitInfo reports ${info.gateCount} and ${info.nState}`,
        ],
        `TapeOut's checks pass locally, and it flattens to gateCount ${stats.gateCount} and nState ${stats.nState}, as circuitInfo reports.`,
      ),
      table,
    };
  } catch (error) {
    if (!(error instanceof EvaluationError)) throw error;
    return {
      check: verdict(
        "well-formed",
        [`it does not evaluate locally: ${error.message}`],
        "",
      ),
      table: null,
    };
  }
}

function solutionBytes(mission: Mission): Hex | null {
  const compiled = compile(mission.solution);
  return compiled.ok ? compiled.bytes : null;
}

// ------------------------------------------------------------------------------- helpers

/** The receipt and transaction, with the receipt check; null after a failed one. */
function readMined(
  facts: { txHash: Hex; receipt: unknown; transaction: unknown },
  checks: SeedCheck[],
): { receipt: SeedReceipt; transaction: SeedTransaction } | null {
  let receipt: SeedReceipt;
  let transaction: SeedTransaction;
  try {
    receipt = parseReceipt(facts.receipt);
    transaction = parseTransaction(facts.transaction);
  } catch (error) {
    if (!(error instanceof RpcShapeError)) throw error;
    checks.push({
      id: "receipt",
      outcome: "fail",
      detail: `The transaction could not be read: ${error.message}.`,
    });
    return null;
  }
  checks.push(
    verdict(
      "receipt",
      [
        sameHex(receipt.transactionHash, facts.txHash) &&
        sameHex(transaction.hash, facts.txHash)
          ? null
          : `the node answered for ${receipt.transactionHash}, not ${facts.txHash}`,
        sameAddress(receipt.from, transaction.from)
          ? null
          : `the receipt names ${receipt.from} as the sender, the transaction ${transaction.from}`,
        receipt.succeeded ? null : "it reverted, so it changed nothing",
      ],
      `Transaction ${receipt.transactionHash} from ${receipt.from} succeeded in block ${receipt.blockNumber}.`,
    ),
  );
  return checks.at(-1)?.outcome === "pass" ? { receipt, transaction } : null;
}

function verdict(
  id: SeedCheckId,
  problems: readonly (string | null)[],
  passDetail: string,
): SeedCheck {
  const found = problems.filter((problem) => problem !== null);
  return found.length === 0
    ? { id, outcome: "pass", detail: passDetail }
    : { id, outcome: "fail", detail: `${capitalized(found.join("; "))}.` };
}

function skipped(id: SeedCheckId, why: string): SeedCheck {
  return { id, outcome: "skipped", detail: `Not checked: ${why}.` };
}

function allPassed(checks: readonly SeedCheck[]): boolean {
  return checks.every((check) => check.outcome === "pass");
}

function decodeElements(
  netlist: Hex,
  nIn: number,
): { ok: true; value: Element[] } | { ok: false; error: string } {
  try {
    return { ok: true, value: decodeNetlist(hexToBytes(netlist), nIn) };
  } catch (error) {
    if (!(error instanceof NetlistError || error instanceof RangeError)) {
      throw error;
    }
    return { ok: false, error: error.message };
  }
}

function distinctTargets(
  elements: readonly Element[],
): { cpu: Address; circuitId: string }[] {
  const targets = new Map<string, { cpu: Address; circuitId: string }>();
  for (const element of elements) {
    if (element.op !== "REF") continue;
    const circuitId = element.id.toString();
    const key = chainKey(element.cpu, circuitId);
    if (!targets.has(key)) targets.set(key, { cpu: element.cpu, circuitId });
  }
  return [...targets.values()];
}

function curatedKeys(
  modules: readonly (CuratedModule | undefined)[],
): string[] {
  return modules.flatMap((module) => (module ? [module.key] : []));
}

function sameBits(a: readonly Bit[], b: readonly Bit[] | undefined): boolean {
  return (
    b !== undefined &&
    a.length === b.length &&
    a.every((bit, index) => bit === b[index])
  );
}

function byteLength(hex: Hex): number {
  return (hex.length - 2) / 2;
}

function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
