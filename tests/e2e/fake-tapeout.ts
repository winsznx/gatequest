import {
  type Abi,
  type Address,
  type DecodeFunctionDataReturnType,
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionResult,
  getAddress,
  type Hex,
  hexToBytes,
  isAddressEqual,
  keccak256,
  numberToHex,
  pad,
  toHex,
  zeroAddress,
} from "viem";
import {
  CURATED_MODULES,
  type GateQuestSeeds,
  MISSIONS,
} from "../../packages/content/src/index";
import implementationCode from "../../packages/tapeout/src/fixtures/circuits-implementation-code.json" with {
  type: "json",
};
import processorCode from "../../packages/tapeout/src/fixtures/processor-proxy-code.json" with {
  type: "json",
};
import transistorsCode from "../../packages/tapeout/src/fixtures/transistors-proxy-code.json" with {
  type: "json",
};
import {
  type Bit,
  beat,
  type CircuitRef,
  type CircuitResolver,
  checkNetlistBytes,
  circuitStats,
  circuitsAbi,
  decodeNetlist,
  type Element,
  evaluateCombinational,
  factoryAbi,
  type ImplementationPins,
  PINNED_IMPLEMENTATIONS,
  packBits,
  type ResolvedCircuit,
  transistorsAbi,
  unpackBits,
  X_LAYER,
} from "../../packages/tapeout/src/index";
import {
  beaconAbi,
  EIP1967_IMPLEMENTATION_SLOT,
  TAPEOUT_BEACONS,
} from "../../packages/tapeout/src/pins";

/*
 * TapeOut's deployment on a fake X Layer, in memory: the factory and its two beacons, the
 * processor and circuit behind every curated module, the GateQuest processor and parents that
 * tests/e2e/data/gatequest-seeds.json pins for the seeded build, and whatever the tests' wallet
 * sends. Reads take a block: a processor, circuit, mint or credit that a transaction made is there
 * from that transaction's block on, so a read pinned to a receipt's block, or to the block before,
 * sees what X Layer would. Contract code is the real proxies' and circuits implementation's (from
 * packages/tapeout/src/fixtures), so code hashes match GateQuest's pins. Fees are the values read
 * on X Layer (docs/ARCHITECTURE.md), and gas is the fork measurements', rounded; the fake claims
 * nothing about X Layer itself.
 */

/** eth_gasPrice: 0.02 gwei. */
export const GAS_PRICE = 20_000_000n;
/** A processor's TAPEOUT_FEE, a compile-time constant of the circuits implementation. */
export const TAPEOUT_FEE = 1_300_000_000_000_000n;
/** factory.deployFee() and the flat protocol fee of every mint, read on 2026-10-18. */
export const DEPLOY_FEE = 6_600_000_000_000_000n;
export const PROTOCOL_FEE = 660_000_000_000_000n;

/**
 * Gas as the fork UI rehearsal of 2026-10-20 measured it: createCPU with GateQuest's terms 740,476,
 * the first 1-NAND mint 137,699, and the press parent's two REFs 267,899, which the tape-out's
 * per-record estimate rounds.
 */
const CREATE_GAS = 740_476n;
const TAPEOUT_BASE_GAS = 180_000n;
const TAPEOUT_GAS_PER_ELEMENT = 44_000n;
const MINT_GAS = 137_699n;

const NAND_ID = 0n;
const LATCH_ID = 1n;
const DEFAULT_SUPPLY_CAP = 10_000n;
/** Selector of ERC1155InsufficientBalance(address,uint256,uint256,uint256). */
const INSUFFICIENT_BALANCE = "0x03dee4c5";

/** Multicall3 as the reader calls it; the selectors are the ones the reader encodes. */
export const multicall3Abi = [
  {
    type: "function",
    name: "aggregate3",
    stateMutability: "payable",
    inputs: [
      {
        name: "calls",
        type: "tuple[]",
        components: [
          { name: "target", type: "address" },
          { name: "allowFailure", type: "bool" },
          { name: "callData", type: "bytes" },
        ],
      },
    ],
    outputs: [
      {
        name: "returnData",
        type: "tuple[]",
        components: [
          { name: "success", type: "bool" },
          { name: "returnData", type: "bytes" },
        ],
      },
    ],
  },
  {
    type: "function",
    name: "getBlockNumber",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "blockNumber", type: "uint256" }],
  },
] as const;

function isHexBytes(value: string): value is Hex {
  return /^0x(?:[0-9a-fA-F]{2})*$/.test(value);
}

function hexCode(code: string): Hex {
  if (!isHexBytes(code)) {
    throw new Error(`fixture code is not hex bytes: ${code.slice(0, 20)}`);
  }
  return code;
}

const CIRCUITS_CODE = hexCode(implementationCode.code);
const PROCESSOR_CODE = hexCode(processorCode.code);
const TRANSISTORS_CODE = hexCode(transistorsCode.code);

/** What reverting a call returns to the node: Error(string) data, or a custom error's. */
export class Revert extends Error {
  readonly data: Hex;

  constructor(
    readonly reason: string,
    data?: Hex,
    cause?: unknown,
  ) {
    super(`execution reverted: ${reason}`, { cause });
    this.data =
      data ??
      `0x08c379a0${encodeAbiParameters([{ type: "string" }], [reason]).slice(2)}`;
  }
}

/**
 * A circuit outside the curated registry, on a processor the factory registered. Its eval runs
 * its netlist unless `answer` says otherwise, which stands for a processor whose answers differ
 * from the netlist it stores. It is there at every block and takes the place of anything else at
 * (cpu, id).
 */
export interface FakeCircuit {
  cpu: Address;
  id: bigint;
  nIn: number;
  nOut: number;
  gateCount: number;
  netlist: Hex;
  owner: Address;
  answer?: (inputs: readonly Bit[]) => Bit[];
}

/** One call as eth_call and eth_estimateGas receive it. */
export interface CallRequest {
  from?: Address;
  to: Address;
  data: Hex;
  /** Wei, as a hex quantity. */
  value?: Hex;
}

/** A transaction the wallet hands over to be mined. */
export interface SentTransaction {
  from: Address;
  to: Address;
  data: Hex;
  value: bigint;
  gas: bigint;
}

interface Processor {
  circuits: Address;
  transistors: Address;
  name: string;
  symbol: string;
  story: string;
  creator: Address;
  supplyCap: bigint;
  mintPrice: bigint;
  /** The block it was created in. */
  since: bigint;
}

interface StoredCircuit {
  cpu: Address;
  id: bigint;
  nIn: number;
  nOut: number;
  nState: number;
  gateCount: number;
  netlist: Hex;
  owner: Address;
  since: bigint;
  answer?: (inputs: readonly Bit[]) => Bit[];
}

/** A change to a balance-like value at a block, such as a mint or a credit. */
interface Delta {
  key: string;
  amount: bigint;
  block: bigint;
}

interface Log {
  address: Address;
  topics: Hex[];
  data: Hex;
}

interface MinedTransaction extends SentTransaction {
  hash: Hex;
  nonce: number;
  blockNumber: bigint;
  succeeded: boolean;
  gasUsed: bigint;
  logs: Log[];
}

/** What a payable call would do: its return data and gas now, its changes once mined. */
interface Plan {
  returnData: Hex;
  gasUsed: bigint;
  apply: (block: bigint) => Log[];
}

/** The call `data` makes on a contract with `abi`; a selector it lacks reverts, as the contract would. */
function decodeCall<const TAbi extends Abi>(
  abi: TAbi,
  data: Hex,
): DecodeFunctionDataReturnType<TAbi> {
  try {
    return decodeFunctionData({ abi, data });
  } catch (error) {
    throw new Revert(`no function ${data.slice(0, 10)}`, "0x", error);
  }
}

/** Event topics with every indexed argument given, as a mined log has them. */
function topicsOf(topics: readonly (Hex | readonly Hex[] | null)[]): Hex[] {
  return topics.map((topic) => {
    if (typeof topic !== "string") {
      throw new Error("A mined log needs every indexed argument.");
    }
    return topic;
  });
}

function lower(address: string): string {
  return address.toLowerCase();
}

function circuitKey(cpu: string, id: bigint): string {
  return `${lower(cpu)}#${id}`;
}

function syntheticAddress(label: string): Address {
  return getAddress(
    `0x${keccak256(toHex(`gatequest/e2e/${label}`)).slice(-40)}`,
  );
}

function quantity(value: Hex | undefined): bigint {
  return value === undefined ? 0n : BigInt(value);
}

export class FakeTapeout {
  private headBlock: bigint;
  private pins: ImplementationPins = { ...PINNED_IMPLEMENTATIONS };
  private readonly processors: Processor[] = [];
  private readonly circuits = new Map<string, StoredCircuit>();
  private readonly overrides = new Map<string, StoredCircuit>();
  /** Transistor balances, keyed `${transistors}:${account}:${id}`. */
  private readonly balances: Delta[] = [];
  /** Transistors minted per transistors contract. */
  private readonly minted: Delta[] = [];
  /** factory.owed, per account. */
  private readonly owed: Delta[] = [];
  private readonly mined = new Map<string, MinedTransaction>();
  private readonly nonces = new Map<string, number>();
  /** Processors createCPU made, so the next one's addresses can be predicted. */
  private created = 0;

  constructor(options: {
    firstBlock: bigint;
    circuits?: readonly FakeCircuit[];
    seeds?: GateQuestSeeds;
  }) {
    this.headBlock = options.firstBlock;
    for (const module of CURATED_MODULES) {
      if (
        !this.processors.some((p) => isAddressEqual(p.circuits, module.cpu))
      ) {
        this.processors.push({
          circuits: module.cpu,
          transistors: syntheticAddress(`transistors/${lower(module.cpu)}`),
          name: module.cpuName,
          symbol: "",
          story: "",
          creator: zeroAddress,
          supplyCap: DEFAULT_SUPPLY_CAP,
          mintPrice: 0n,
          since: 0n,
        });
      }
      this.circuits.set(circuitKey(module.cpu, BigInt(module.circuitId)), {
        cpu: module.cpu,
        id: BigInt(module.circuitId),
        nIn: module.nIn,
        nOut: module.nOut,
        nState: module.nState,
        gateCount: module.gateCount,
        netlist: module.netlist,
        owner: module.currentOwner,
        since: 0n,
      });
    }
    // The published LATCH circuits the memory missions compare with through step().
    for (const mission of MISSIONS) {
      const reference = mission.memory?.reference;
      if (reference === undefined) continue;
      if (
        !this.processors.some((p) => isAddressEqual(p.circuits, reference.cpu))
      ) {
        this.processors.push({
          circuits: reference.cpu,
          transistors: syntheticAddress(`transistors/${lower(reference.cpu)}`),
          name: reference.cpuName,
          symbol: "",
          story: "",
          creator: zeroAddress,
          supplyCap: DEFAULT_SUPPLY_CAP,
          mintPrice: 0n,
          since: 0n,
        });
      }
      this.circuits.set(
        circuitKey(reference.cpu, BigInt(reference.circuitId)),
        {
          cpu: reference.cpu,
          id: BigInt(reference.circuitId),
          nIn: reference.nIn,
          nOut: reference.nOut,
          nState: reference.nState,
          gateCount: 8,
          netlist: reference.netlist,
          owner: reference.owner,
          since: 0n,
        },
      );
    }
    const { seeds } = options;
    if (seeds?.processor) {
      const { processor } = seeds;
      this.processors.push({
        circuits: processor.cpu,
        transistors: processor.transistors,
        name: processor.name,
        symbol: processor.symbol,
        story: "",
        creator: processor.creator,
        supplyCap: DEFAULT_SUPPLY_CAP,
        mintPrice: 0n,
        since: BigInt(processor.createdAtBlock),
      });
      for (const parent of seeds.compositions) {
        this.storeCircuit({
          cpu: parent.cpu,
          id: BigInt(parent.circuitId),
          nIn: parent.nIn,
          nOut: parent.nOut,
          netlist: parent.netlist,
          owner: parent.author,
          since: BigInt(parent.tapeoutBlock),
        });
      }
    }
    for (const circuit of options.circuits ?? []) this.override(circuit);
  }

  get head(): bigint {
    return this.headBlock;
  }

  /** The next block, as each eth_call at "latest" sees one, so two answers are told apart. */
  nextBlock(): bigint {
    this.headBlock += 1n;
    return this.headBlock;
  }

  /** The block a read's tag names: the head for "latest". */
  blockOf(tag: unknown): bigint {
    return typeof tag === "string" && tag.startsWith("0x")
      ? BigInt(tag)
      : this.headBlock;
  }

  /** Serves `circuit` at its (cpu, id) at every block, in place of anything stored there. */
  override(circuit: FakeCircuit): void {
    const decoded = decodeNetlist(hexToBytes(circuit.netlist), circuit.nIn);
    this.overrides.set(circuitKey(circuit.cpu, circuit.id), {
      ...circuit,
      nState: decoded.filter((element) => element.op === "LATCH").length,
      since: 0n,
    });
  }

  /** Makes the factory's implementation slot name `address`, as an upgrade of the factory would. */
  changeFactoryImplementation(address: Address): void {
    this.pins = { ...this.pins, factoryImplementation: address };
  }

  restorePins(): void {
    this.pins = { ...PINNED_IMPLEMENTATIONS };
  }

  /** Every transaction mined so far, oldest first. */
  transactions(): readonly MinedTransaction[] {
    return [...this.mined.values()];
  }

  /** The addresses the next createCPU gives its processor and transistors contract. */
  nextProcessor(): { circuits: Address; transistors: Address } {
    return {
      circuits: syntheticAddress(`created/${this.created}/circuits`),
      transistors: syntheticAddress(`created/${this.created}/transistors`),
    };
  }

  /** The processor at `address` at `block`, if the factory had registered one there. */
  processorAt(address: Address, block: bigint): Processor | undefined {
    return this.processors.find(
      (processor) =>
        isAddressEqual(processor.circuits, address) && processor.since <= block,
    );
  }

  /** eth_call at `block`. */
  call(request: CallRequest, block: bigint): Hex {
    const { to, data } = request;
    if (isAddressEqual(to, X_LAYER.multicall3)) {
      return this.multicall(data, block);
    }
    if (isAddressEqual(to, X_LAYER.factory)) {
      return this.factoryCall(request, block);
    }
    if (
      isAddressEqual(to, TAPEOUT_BEACONS.circuits) ||
      isAddressEqual(to, TAPEOUT_BEACONS.transistors)
    ) {
      decodeCall(beaconAbi, data);
      return encodeFunctionResult({
        abi: beaconAbi,
        functionName: "implementation",
        result: isAddressEqual(to, TAPEOUT_BEACONS.circuits)
          ? this.pins.circuitsImplementation
          : this.pins.transistorsImplementation,
      });
    }
    const processor = this.processorAt(to, block);
    if (processor) return this.processorCall(processor, request, block);
    const owner = this.processors.find(
      (candidate) =>
        isAddressEqual(candidate.transistors, to) && candidate.since <= block,
    );
    if (owner) return this.transistorsCall(owner, request, block);
    // An address without code answers an eth_call with no data.
    return "0x";
  }

  /** eth_estimateGas: what a createCPU, tapeout or mint would use, or its revert. */
  estimateGas(request: CallRequest, block: bigint): bigint {
    const plan = this.plan(request, block);
    if (plan === undefined) return 30_000n;
    return plan.gasUsed;
  }

  /** eth_getCode: the real proxies' and circuits implementation's code, from their block on. */
  code(address: Address, block: bigint): Hex {
    if (
      isAddressEqual(address, PINNED_IMPLEMENTATIONS.circuitsImplementation)
    ) {
      return CIRCUITS_CODE;
    }
    if (this.processorAt(address, block)) return PROCESSOR_CODE;
    const transistors = this.processors.some(
      (processor) =>
        isAddressEqual(processor.transistors, address) &&
        processor.since <= block,
    );
    return transistors ? TRANSISTORS_CODE : "0x";
  }

  /** eth_getStorageAt: the factory's EIP-1967 implementation slot; every other slot reads 0. */
  storage(address: Address, slot: Hex): Hex {
    if (
      isAddressEqual(address, X_LAYER.factory) &&
      slot.toLowerCase() === EIP1967_IMPLEMENTATION_SLOT
    ) {
      return pad(this.pins.factoryImplementation, { size: 32 });
    }
    return pad("0x0", { size: 32 });
  }

  /** The outputs eval returns, packed LSB-first; reverts for a circuit that does not exist. */
  evaluate(cpu: Address, id: bigint, inputs: Hex, block: bigint): Hex {
    const circuit = this.circuitAt(cpu, id, block);
    if (circuit === undefined) throw new Revert("no circuit");
    const bits = unpackBits(hexToBytes(inputs), circuit.nIn);
    const outputs =
      circuit.answer?.(bits) ??
      evaluateCombinational(
        {
          nIn: circuit.nIn,
          nOut: circuit.nOut,
          elements: decodeNetlist(hexToBytes(circuit.netlist), circuit.nIn),
        },
        bits,
        this.resolver(block),
      );
    return packBits(outputs);
  }

  /** One beat with the caller's state, as step returns it: [newState, outputs], packed LSB-first. */
  step(
    cpu: Address,
    id: bigint,
    state: Hex,
    inputs: Hex,
    block: bigint,
  ): readonly [Hex, Hex] {
    const circuit = this.circuitAt(cpu, id, block);
    if (circuit === undefined) throw new Revert("no circuit");
    const result = beat(
      {
        nIn: circuit.nIn,
        nOut: circuit.nOut,
        elements: decodeNetlist(hexToBytes(circuit.netlist), circuit.nIn),
      },
      unpackBits(hexToBytes(state), circuit.nState),
      unpackBits(hexToBytes(inputs), circuit.nIn),
      this.resolver(block),
    );
    return [packBits(result.newState), packBits(result.outputs)];
  }

  /**
   * Mines `tx` in a new block, as a wallet's broadcast would, and returns its hash. A call that
   * reverts is mined too, with status 0 and no changes.
   */
  send(tx: SentTransaction): Hex {
    const block = this.nextBlock();
    const nonce = this.nonces.get(lower(tx.from)) ?? 0;
    this.nonces.set(lower(tx.from), nonce + 1);
    const hash = keccak256(
      toHex(`gatequest/e2e/tx/${this.mined.size}/${lower(tx.from)}/${nonce}`),
    );
    let mined: MinedTransaction;
    try {
      const plan = this.plan(
        {
          from: tx.from,
          to: tx.to,
          data: tx.data,
          value: numberToHex(tx.value),
        },
        block,
      );
      mined = {
        ...tx,
        hash,
        nonce,
        blockNumber: block,
        succeeded: true,
        gasUsed: plan?.gasUsed ?? 21_000n,
        logs: plan?.apply(block) ?? [],
      };
    } catch (error) {
      if (!(error instanceof Revert)) throw error;
      mined = {
        ...tx,
        hash,
        nonce,
        blockNumber: block,
        succeeded: false,
        gasUsed: 60_000n,
        logs: [],
      };
    }
    this.mined.set(hash.toLowerCase(), mined);
    return hash;
  }

  /** eth_getTransactionReceipt's answer. */
  receipt(hash: Hex): Record<string, unknown> | null {
    const tx = this.mined.get(hash.toLowerCase());
    if (tx === undefined) return null;
    const blockHash = keccak256(toHex(`gatequest/e2e/block/${tx.blockNumber}`));
    return {
      transactionHash: tx.hash,
      transactionIndex: "0x0",
      blockHash,
      blockNumber: numberToHex(tx.blockNumber),
      from: tx.from,
      to: tx.to,
      cumulativeGasUsed: numberToHex(tx.gasUsed),
      gasUsed: numberToHex(tx.gasUsed),
      effectiveGasPrice: numberToHex(GAS_PRICE),
      contractAddress: null,
      logs: tx.logs.map((log, index) => ({
        ...log,
        blockHash,
        blockNumber: numberToHex(tx.blockNumber),
        transactionHash: tx.hash,
        transactionIndex: "0x0",
        logIndex: numberToHex(index),
        removed: false,
      })),
      logsBloom: `0x${"0".repeat(512)}`,
      status: tx.succeeded ? "0x1" : "0x0",
      type: "0x2",
    };
  }

  /** eth_getTransactionByHash's answer. */
  transaction(hash: Hex): Record<string, unknown> | null {
    const tx = this.mined.get(hash.toLowerCase());
    if (tx === undefined) return null;
    return {
      hash: tx.hash,
      from: tx.from,
      to: tx.to,
      input: tx.data,
      value: numberToHex(tx.value),
      gas: numberToHex(tx.gas),
      nonce: numberToHex(tx.nonce),
      chainId: numberToHex(X_LAYER.chainId),
      blockNumber: numberToHex(tx.blockNumber),
      blockHash: keccak256(toHex(`gatequest/e2e/block/${tx.blockNumber}`)),
      transactionIndex: "0x0",
      type: "0x2",
      maxFeePerGas: numberToHex(GAS_PRICE),
      maxPriorityFeePerGas: "0x0",
      gasPrice: numberToHex(GAS_PRICE),
    };
  }

  // ------------------------------------------------------------------------------ contracts

  /**
   * aggregate3 runs each call at `block`; getBlockNumber() inside it reports that block. A call
   * that reverts without allowFailure reverts the whole batch with Multicall3's own reason, which
   * hides the inner one, as on X Layer.
   */
  private multicall(data: Hex, block: bigint): Hex {
    const decoded = decodeCall(multicall3Abi, data);
    if (decoded.functionName === "getBlockNumber") {
      return encodeFunctionResult({
        abi: multicall3Abi,
        functionName: "getBlockNumber",
        result: block,
      });
    }
    const [calls] = decoded.args;
    const results = calls.map((call) => {
      try {
        return {
          success: true,
          returnData: this.call(
            { to: call.target, data: call.callData },
            block,
          ),
        };
      } catch (error) {
        if (!(error instanceof Revert) || !call.allowFailure) {
          throw error instanceof Revert
            ? new Revert("Multicall3: call failed", undefined, error)
            : error;
        }
        return { success: false, returnData: error.data };
      }
    });
    return encodeFunctionResult({
      abi: multicall3Abi,
      functionName: "aggregate3",
      result: results,
    });
  }

  private factoryCall(request: CallRequest, block: bigint): Hex {
    const decoded = decodeCall(factoryAbi, request.data);
    switch (decoded.functionName) {
      case "isCPU":
        return encodeFunctionResult({
          abi: factoryAbi,
          functionName: "isCPU",
          result: this.processorAt(decoded.args[0], block) !== undefined,
        });
      case "deployFee":
        return encodeFunctionResult({
          abi: factoryAbi,
          functionName: "deployFee",
          result: DEPLOY_FEE,
        });
      case "protocolFee":
        return encodeFunctionResult({
          abi: factoryAbi,
          functionName: "protocolFee",
          result: PROTOCOL_FEE,
        });
      case "owed":
        return encodeFunctionResult({
          abi: factoryAbi,
          functionName: "owed",
          result: this.sum(this.owed, lower(decoded.args[0]), block),
        });
      case "cpuCount":
        return encodeFunctionResult({
          abi: factoryAbi,
          functionName: "cpuCount",
          result: BigInt(this.registered(block).length),
        });
      case "cpuAt": {
        const processor = this.registered(block)[Number(decoded.args[0])];
        if (processor === undefined) throw new Revert("index out of range");
        return encodeFunctionResult({
          abi: factoryAbi,
          functionName: "cpuAt",
          result: processor.circuits,
        });
      }
      case "createCPU":
        return this.planOrThrow(request, block).returnData;
      case "withdraw":
        throw new Revert("nothing owed");
    }
  }

  private processorCall(
    processor: Processor,
    request: CallRequest,
    block: bigint,
  ): Hex {
    const decoded = decodeCall(circuitsAbi, request.data);
    const cpu = processor.circuits;
    switch (decoded.functionName) {
      case "eval": {
        const [id, inputs] = decoded.args;
        return encodeFunctionResult({
          abi: circuitsAbi,
          functionName: "eval",
          result: this.evaluate(cpu, id, inputs, block),
        });
      }
      case "step": {
        const [id, state, inputs] = decoded.args;
        return encodeFunctionResult({
          abi: circuitsAbi,
          functionName: "step",
          result: this.step(cpu, id, state, inputs, block),
        });
      }
      case "circuitInfo": {
        const circuit = this.existing(cpu, decoded.args[0], block);
        return encodeFunctionResult({
          abi: circuitsAbi,
          functionName: "circuitInfo",
          result: [
            circuit.nIn,
            circuit.nOut,
            circuit.nState,
            circuit.gateCount,
          ],
        });
      }
      case "netlist":
        return encodeFunctionResult({
          abi: circuitsAbi,
          functionName: "netlist",
          result: this.existing(cpu, decoded.args[0], block).netlist,
        });
      case "ownerOf":
        return encodeFunctionResult({
          abi: circuitsAbi,
          functionName: "ownerOf",
          result: this.existing(cpu, decoded.args[0], block).owner,
        });
      case "nextId":
        return encodeFunctionResult({
          abi: circuitsAbi,
          functionName: "nextId",
          result: this.nextId(cpu, block),
        });
      case "TAPEOUT_FEE":
        return encodeFunctionResult({
          abi: circuitsAbi,
          functionName: "TAPEOUT_FEE",
          result: TAPEOUT_FEE,
        });
      case "transistors":
        return encodeFunctionResult({
          abi: circuitsAbi,
          functionName: "transistors",
          result: processor.transistors,
        });
      case "name":
        return encodeFunctionResult({
          abi: circuitsAbi,
          functionName: "name",
          result: processor.name,
        });
      case "symbol":
        return encodeFunctionResult({
          abi: circuitsAbi,
          functionName: "symbol",
          result: processor.symbol,
        });
      case "tapeout":
        return this.planOrThrow(request, block).returnData;
    }
  }

  private transistorsCall(
    processor: Processor,
    request: CallRequest,
    block: bigint,
  ): Hex {
    const decoded = decodeCall(transistorsAbi, request.data);
    const contract = processor.transistors;
    const uint = (
      functionName:
        | "mintPrice"
        | "protocolFee"
        | "supplyCap"
        | "minted"
        | "NAND"
        | "LATCH",
      result: bigint,
    ): Hex =>
      encodeFunctionResult({ abi: transistorsAbi, functionName, result });
    switch (decoded.functionName) {
      case "mint":
        return this.planOrThrow(request, block).returnData;
      case "mintPrice":
        return uint("mintPrice", processor.mintPrice);
      case "protocolFee":
        return uint("protocolFee", PROTOCOL_FEE);
      case "supplyCap":
        return uint("supplyCap", processor.supplyCap);
      case "minted":
        return uint("minted", this.sum(this.minted, lower(contract), block));
      case "NAND":
        return uint("NAND", NAND_ID);
      case "LATCH":
        return uint("LATCH", LATCH_ID);
      case "creator":
        return encodeFunctionResult({
          abi: transistorsAbi,
          functionName: "creator",
          result: processor.creator,
        });
      case "balanceOf": {
        const [account, id] = decoded.args;
        return encodeFunctionResult({
          abi: transistorsAbi,
          functionName: "balanceOf",
          result: this.balanceOf(contract, account, id, block),
        });
      }
      case "cpuName":
        return encodeFunctionResult({
          abi: transistorsAbi,
          functionName: "cpuName",
          result: processor.name,
        });
      case "cpuSymbol":
        return encodeFunctionResult({
          abi: transistorsAbi,
          functionName: "cpuSymbol",
          result: processor.symbol,
        });
      case "circuits":
        return encodeFunctionResult({
          abi: transistorsAbi,
          functionName: "circuits",
          result: processor.circuits,
        });
      case "story":
        return encodeFunctionResult({
          abi: transistorsAbi,
          functionName: "story",
          result: processor.story,
        });
      case "owed":
        return encodeFunctionResult({
          abi: transistorsAbi,
          functionName: "owed",
          result: 0n,
        });
      case "withdraw":
        throw new Revert("nothing owed");
    }
  }

  // -------------------------------------------------------------------- payable calls

  private planOrThrow(request: CallRequest, block: bigint): Plan {
    const plan = this.plan(request, block);
    if (plan === undefined) throw new Revert("not a payable call");
    return plan;
  }

  /** What createCPU, tapeout or mint would do at `block`; undefined for any other call. */
  private plan(request: CallRequest, block: bigint): Plan | undefined {
    const from = request.from ?? zeroAddress;
    const value = quantity(request.value);
    if (isAddressEqual(request.to, X_LAYER.factory)) {
      const decoded = decodeCall(factoryAbi, request.data);
      if (decoded.functionName !== "createCPU") return undefined;
      return this.planCreate(from, value, decoded.args);
    }
    const processor = this.processorAt(request.to, block);
    if (processor) {
      const decoded = decodeCall(circuitsAbi, request.data);
      if (decoded.functionName !== "tapeout") return undefined;
      return this.planTapeout(processor, from, value, decoded.args, block);
    }
    const owner = this.processors.find(
      (candidate) =>
        isAddressEqual(candidate.transistors, request.to) &&
        candidate.since <= block,
    );
    if (owner) {
      const decoded = decodeCall(transistorsAbi, request.data);
      if (decoded.functionName !== "mint") return undefined;
      return this.planMint(owner, from, value, decoded.args, block);
    }
    return undefined;
  }

  private planCreate(
    from: Address,
    value: bigint,
    [name, symbol, story, supplyCap, mintPrice]: readonly [
      string,
      string,
      string,
      bigint,
      bigint,
    ],
  ): Plan {
    if (value < DEPLOY_FEE) throw new Revert("deploy fee");
    const { circuits, transistors } = this.nextProcessor();
    return {
      returnData: encodeFunctionResult({
        abi: factoryAbi,
        functionName: "createCPU",
        result: [transistors, circuits],
      }),
      gasUsed: CREATE_GAS,
      apply: (block) => {
        this.created += 1;
        this.processors.push({
          circuits,
          transistors,
          name,
          symbol,
          story,
          creator: from,
          supplyCap,
          mintPrice,
          since: block,
        });
        if (value > DEPLOY_FEE) {
          this.owed.push({
            key: lower(from),
            amount: value - DEPLOY_FEE,
            block,
          });
        }
        return [
          {
            address: getAddress(X_LAYER.factory),
            topics: topicsOf(
              encodeEventTopics({
                abi: factoryAbi,
                eventName: "CPUCreated",
                args: { circuits, transistors, creator: from },
              }),
            ),
            data: encodeAbiParameters(
              [{ type: "string" }, { type: "uint256" }, { type: "uint256" }],
              [name, supplyCap, mintPrice],
            ),
          },
        ];
      },
    };
  }

  private planTapeout(
    processor: Processor,
    from: Address,
    value: bigint,
    [netlist, nIn, nOut]: readonly [Hex, number, number],
    block: bigint,
  ): Plan {
    if (value !== TAPEOUT_FEE) throw new Revert("tapeout fee");
    const bytes = hexToBytes(netlist);
    const resolve = this.resolver(block);
    const [issue] = checkNetlistBytes(bytes, nIn, nOut, resolve);
    if (issue !== undefined) throw new Revert(issue.code);
    const elements = decodeNetlist(bytes, nIn);
    const burns = [
      [NAND_ID, elements.filter((element) => element.op === "NAND").length],
      [LATCH_ID, elements.filter((element) => element.op === "LATCH").length],
    ] as const;
    for (const [id, count] of burns) {
      const held = this.balanceOf(processor.transistors, from, id, block);
      if (held < BigInt(count)) {
        throw new Revert(
          "ERC1155InsufficientBalance",
          `${INSUFFICIENT_BALANCE}${encodeAbiParameters(
            [
              { type: "address" },
              { type: "uint256" },
              { type: "uint256" },
              { type: "uint256" },
            ],
            [from, held, BigInt(count), id],
          ).slice(2)}`,
        );
      }
    }
    const id = this.nextId(processor.circuits, block);
    const stats = circuitStats({ nIn, nOut, elements }, resolve);
    return {
      returnData: encodeFunctionResult({
        abi: circuitsAbi,
        functionName: "tapeout",
        result: id,
      }),
      gasUsed:
        TAPEOUT_BASE_GAS + TAPEOUT_GAS_PER_ELEMENT * BigInt(elements.length),
      apply: (mined) => {
        for (const [token, count] of burns) {
          if (count > 0) {
            this.balances.push({
              key: `${lower(processor.transistors)}:${lower(from)}:${token}`,
              amount: -BigInt(count),
              block: mined,
            });
          }
        }
        this.storeCircuit({
          cpu: processor.circuits,
          id,
          nIn,
          nOut,
          netlist,
          owner: from,
          since: mined,
        });
        return [
          {
            address: processor.circuits,
            topics: topicsOf(
              encodeEventTopics({
                abi: circuitsAbi,
                eventName: "Transfer",
                args: { from: zeroAddress, to: from, tokenId: id },
              }),
            ),
            data: "0x",
          },
          {
            address: processor.circuits,
            topics: topicsOf(
              encodeEventTopics({
                abi: circuitsAbi,
                eventName: "TapedOut",
                args: { circuitId: id, author: from },
              }),
            ),
            data: encodeAbiParameters(
              [{ type: "uint32" }, { type: "uint32" }],
              [stats.gateCount, stats.nState],
            ),
          },
        ];
      },
    };
  }

  private planMint(
    processor: Processor,
    from: Address,
    value: bigint,
    [id, amount]: readonly [bigint, bigint],
    block: bigint,
  ): Plan {
    if (id !== NAND_ID && id !== LATCH_ID) throw new Revert("bad id");
    if (amount === 0n) throw new Revert("zero");
    const contract = processor.transistors;
    const minted = this.sum(this.minted, lower(contract), block);
    if (minted + amount > processor.supplyCap) throw new Revert("supply cap");
    if (value < amount * processor.mintPrice + PROTOCOL_FEE) {
      throw new Revert("insufficient");
    }
    return {
      returnData: "0x",
      gasUsed: MINT_GAS,
      apply: (mined) => {
        this.minted.push({ key: lower(contract), amount, block: mined });
        this.balances.push({
          key: `${lower(contract)}:${lower(from)}:${id}`,
          amount,
          block: mined,
        });
        return [
          {
            address: contract,
            topics: topicsOf(
              encodeEventTopics({
                abi: transistorsAbi,
                eventName: "TransferSingle",
                args: { operator: from, from: zeroAddress, to: from },
              }),
            ),
            data: encodeAbiParameters(
              [{ type: "uint256" }, { type: "uint256" }],
              [id, amount],
            ),
          },
          {
            address: contract,
            topics: topicsOf(
              encodeEventTopics({
                abi: transistorsAbi,
                eventName: "Minted",
                args: { to: from, id },
              }),
            ),
            data: encodeAbiParameters(
              [{ type: "uint256" }, { type: "uint256" }],
              [amount, value],
            ),
          },
        ];
      },
    };
  }

  // -------------------------------------------------------------------------------- state

  private registered(block: bigint): Processor[] {
    return this.processors.filter((processor) => processor.since <= block);
  }

  private storeCircuit(
    circuit: Omit<StoredCircuit, "nState" | "gateCount">,
  ): void {
    const elements = decodeNetlist(hexToBytes(circuit.netlist), circuit.nIn);
    const stats = circuitStats(
      { nIn: circuit.nIn, nOut: circuit.nOut, elements },
      this.resolver(circuit.since),
    );
    this.circuits.set(circuitKey(circuit.cpu, circuit.id), {
      ...circuit,
      ...stats,
    });
  }

  private circuitAt(
    cpu: Address,
    id: bigint,
    block: bigint,
  ): StoredCircuit | undefined {
    const key = circuitKey(cpu, id);
    const circuit = this.overrides.get(key) ?? this.circuits.get(key);
    return circuit !== undefined && circuit.since <= block
      ? circuit
      : undefined;
  }

  private existing(cpu: Address, id: bigint, block: bigint): StoredCircuit {
    const circuit = this.circuitAt(cpu, id, block);
    if (circuit === undefined) throw new Revert("no circuit");
    return circuit;
  }

  /** The id the next tape-out on `cpu` gets: one more than the highest so far, from 1. */
  private nextId(cpu: Address, block: bigint): bigint {
    let highest = 0n;
    for (const circuit of this.circuits.values()) {
      if (isAddressEqual(circuit.cpu, cpu) && circuit.since <= block) {
        highest = circuit.id > highest ? circuit.id : highest;
      }
    }
    return highest + 1n;
  }

  /** Resolves REFs to every circuit on a processor registered at `block`, as tapeout and eval do. */
  private resolver(block: bigint): CircuitResolver {
    return (ref: CircuitRef): ResolvedCircuit | undefined => {
      if (this.processorAt(ref.cpu, block) === undefined) return undefined;
      const circuit = this.circuitAt(ref.cpu, ref.id, block);
      if (circuit === undefined) return undefined;
      const elements: Element[] = decodeNetlist(
        hexToBytes(circuit.netlist),
        circuit.nIn,
      );
      return {
        nIn: circuit.nIn,
        nOut: circuit.nOut,
        nState: circuit.nState,
        elements,
      };
    };
  }

  private balanceOf(
    transistors: Address,
    account: Address,
    id: bigint,
    block: bigint,
  ): bigint {
    return this.sum(
      this.balances,
      `${lower(transistors)}:${lower(account)}:${id}`,
      block,
    );
  }

  private sum(deltas: readonly Delta[], key: string, block: bigint): bigint {
    return deltas
      .filter((delta) => delta.key === key && delta.block <= block)
      .reduce((total, delta) => total + delta.amount, 0n);
  }
}
