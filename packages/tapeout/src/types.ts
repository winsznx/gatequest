/**
 * Wire-level types for TapeOut circuits, as specified by TAP-02
 * ("Circuit Netlist Format and Evaluation Semantics") and verified against
 * X Layer mainnet. Everything here is chain-agnostic data; RPC lives in client.ts.
 */

export type Hex = `0x${string}`;
export type Address = `0x${string}`;
export type Bit = 0 | 1;

export type NandElement = { op: "NAND"; a: number; b: number };
export type LatchElement = { op: "LATCH"; d: number };
export type RefElement = {
  op: "REF";
  /** Circuits (processor) contract address of the referenced circuit. */
  cpu: Address;
  id: bigint;
  nIns: number;
  nOuts: number;
  /** Signal indices feeding the referenced circuit, one per input pin. */
  ins: number[];
};
export type Element = NandElement | LatchElement | RefElement;

/** A netlist plus the pin counts that the processor stores alongside it. */
export interface Netlist {
  nIn: number;
  nOut: number;
  elements: Element[];
}

/** Identity of a taped-out circuit: (processor contract, circuit id). */
export interface CircuitRef {
  cpu: Address;
  id: bigint;
}

/** `circuitInfo(id)` as returned by a processor. gateCount and nState are flattened through REFs. */
export interface CircuitInfo {
  nIn: number;
  nOut: number;
  nState: number;
  gateCount: number;
}

/** A circuit whose REF children can be looked up, ready for local evaluation. */
export interface ResolvedCircuit extends Netlist {
  nState: number;
}

/** Returns the decoded child of a REF, or undefined when it is unknown to the caller. */
export type CircuitResolver = (ref: CircuitRef) => ResolvedCircuit | undefined;

/**
 * Codes mirror the processor's revert reasons (TAP-02 §3) so a local rejection
 * reads the same as the chain's, plus codes for checks only tools perform.
 */
export type NetlistIssueCode =
  | "bad opcode"
  | "truncated record"
  | "no outputs"
  | "too many pins"
  | "too few signals for outputs"
  | "NAND: future signal"
  | "REF: future signal"
  | "LATCH d out of range"
  | "REF: unresolved"
  | "REF: pin mismatch"
  | "size overflow"
  | "too many signals";

export interface NetlistIssue {
  code: NetlistIssueCode;
  message: string;
  /** Index of the offending element, when there is one. */
  element?: number;
  /** Byte offset in the encoded netlist, for decode failures. */
  offset?: number;
}

export interface BeatResult {
  newState: Bit[];
  outputs: Bit[];
}

/**
 * Where a chain result came from. "x-layer" is X Layer itself, through public RPCs. "local-fork" is
 * a loopback or private-network node, such as an anvil fork of X Layer, which a reader only uses
 * when its caller passes allowLocalFork. A fork answers with chain id 196 too, so this is the only
 * thing that tells its results apart, and they must never be shown as X Layer's.
 */
export type ChainNetwork = "x-layer" | "local-fork";

/** How one HTTP request to an RPC endpoint ended. */
export type RpcAttemptOutcome =
  /** A JSON-RPC result came back. */
  | "answered"
  /** The endpoint answered that the call reverted. */
  | "reverted"
  /** HTTP 429, 502, 503 or 504, or JSON-RPC -32016: the endpoint is busy, so it is asked again. */
  | "overloaded"
  /** No answer within the timeout of the attempt. */
  | "timeout"
  /** The endpoint could not be reached, or failed with another HTTP 5xx. */
  | "unavailable"
  /** Any other HTTP or JSON-RPC error, or a response that is not JSON-RPC. */
  | "error"
  /** The caller cancelled it before the endpoint answered. */
  | "aborted";

/** One HTTP request a reader sent: where it went, how it ended and how long it took. */
export interface RpcAttempt {
  url: string;
  outcome: RpcAttemptOutcome;
  /** Milliseconds from sending the request to its answer or failure, by performance.now(). */
  ms: number;
}

/**
 * One `eval` read from the chain, with everything a reviewer needs to repeat it:
 * the exact calldata, the processor, the block it ran at and how long it took.
 */
/** One `step(id, state, inputs)` answer, read through Multicall3 with the block it ran at. */
export interface ChainStep {
  chainId: number;
  network: ChainNetwork;
  cpu: Address;
  id: bigint;
  state: Bit[];
  inputs: Bit[];
  newState: Bit[];
  outputs: Bit[];
  blockNumber: bigint;
  rpcUrl: string;
  /** Calldata of the inner `step(id, state, inputs)` call, repeatable directly against `cpu`. */
  calldata: Hex;
  latencyMs: number;
}

export interface ChainEvaluation {
  chainId: number;
  /** Set on every evaluation a reader returns; a value built by hand may leave it out. */
  network?: ChainNetwork;
  cpu: Address;
  id: bigint;
  inputs: Bit[];
  packedInput: Hex;
  packedOutput: Hex;
  outputs: Bit[];
  blockNumber: bigint;
  rpcUrl: string;
  /** Calldata of the inner `eval(id, inputs)` call, repeatable directly against `cpu`. */
  calldata: Hex;
  /** The read is bundled with getBlockNumber() through Multicall3 so the block is exact. */
  via: "multicall3";
  /** performance.now()/Date.now() style millisecond timestamps captured by the caller's clock. */
  startedAt: number;
  completedAt: number;
  latencyMs: number;
  /**
   * Every attempt at the eth_calls that carried the evals of the read that returned this row, in
   * the order they were sent: an overloaded endpoint asked again, endpoints that gave no answer,
   * and the calls that answered (latencyMs times the one that answered this row). Rows from one
   * evaluate or evaluateMany call share the list. The reader's eth_chainId check and circuitInfo
   * read are left out; an endpoint where either gave no answer is left as well, so the list can
   * show an answered attempt on an endpoint that the read then moved on from. Set on every
   * evaluation a reader returns; a value built by hand may leave it out.
   */
  attempts?: readonly RpcAttempt[];
}
