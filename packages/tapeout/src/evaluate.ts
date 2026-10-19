import { NetlistError } from "./codec";
import { EvaluationError } from "./evaluation-error";
import { isPinCount, isSignalBelow, MAX_PINS } from "./limits";
import { indexToBits } from "./packing";
import { refKey, refLabel } from "./ref-key";
import { flattenStats } from "./stats";
import type {
  BeatResult,
  Bit,
  CircuitRef,
  CircuitResolver,
  Netlist,
  RefElement,
} from "./types";

/** Bounds applied before any evaluation, because a short netlist can expand to any size through REF (TAP-02 §7.1). */
export interface EvalLimits {
  /** Deepest REF nesting allowed; the root circuit is depth 0. */
  maxDepth: number;
  /** Most NAND + LATCH gates allowed after flattening every REF. */
  maxGates: number;
}

export const DEFAULT_EVAL_LIMITS: Readonly<EvalLimits> = Object.freeze({
  maxDepth: 32,
  maxGates: 200_000,
});

const MAX_TRUTH_TABLE_INPUTS = 16;

/** nState and gateCount flattened through REFs, as the processor's circuitInfo reports them. */
export function circuitStats(
  netlist: Netlist,
  resolve: CircuitResolver,
): { nState: number; gateCount: number } {
  const { nState, gateCount } = flattenStats(netlist, resolve, "throw");
  return { nState, gateCount };
}

/**
 * One beat (TAP-02 §4): LATCHes output the state they were given, REFs run one beat of their
 * target on their contiguous block of state, and every LATCH samples its d after all elements.
 * Throws NetlistError for a netlist the processor would reject and EvaluationError when a limit is hit
 * or a REF target is not resolvable.
 */
export function beat(
  netlist: Netlist,
  state: readonly Bit[],
  inputs: readonly Bit[],
  resolve: CircuitResolver,
  limits: EvalLimits = DEFAULT_EVAL_LIMITS,
): BeatResult {
  const program = compile(netlist, resolve, limits);
  assertVector(inputs, program.nIn, "inputs");
  assertVector(state, program.nState, "state");
  return run(program, state, inputs, new Uint8Array(program.slotCount));
}

/** Outputs of a circuit without state, as `eval` returns them. Throws "has latch: use step" otherwise. */
export function evaluateCombinational(
  netlist: Netlist,
  inputs: readonly Bit[],
  resolve: CircuitResolver,
): Bit[] {
  const program = compile(netlist, resolve, DEFAULT_EVAL_LIMITS);
  assertCombinational(program);
  assertVector(inputs, program.nIn, "inputs");
  return run(program, [], inputs, new Uint8Array(program.slotCount)).outputs;
}

/** Outputs for every input vector; row i holds the outputs for the inputs whose LSB-first packing is i. */
export function truthTable(
  netlist: Netlist,
  resolve: CircuitResolver,
): Bit[][] {
  if (netlist.nIn > MAX_TRUTH_TABLE_INPUTS) {
    throw new EvaluationError(
      "INVALID_ARGUMENT",
      `truth tables are limited to ${MAX_TRUTH_TABLE_INPUTS} inputs (${2 ** MAX_TRUTH_TABLE_INPUTS} rows); this circuit has ${netlist.nIn}`,
    );
  }
  const program = compile(netlist, resolve, DEFAULT_EVAL_LIMITS);
  assertCombinational(program);
  const scratch = new Uint8Array(program.slotCount);
  return Array.from(
    { length: 2 ** program.nIn },
    (_, index) =>
      run(program, [], indexToBits(index, program.nIn), scratch).outputs,
  );
}

/**
 * A netlist with every REF inlined into one straight-line program over "slots". Slots 0 and 1 are
 * the constants, 2 … 1 + nIn the inputs, and gate i writes slot 2 + nIn + i. A REF adds no slots of
 * its own: its outputs are aliases of its target's output slots.
 */
interface Program {
  nIn: number;
  nState: number;
  slotCount: number;
  /** Gate i is a NAND of slots gateA[i] and gateB[i], or, when gateB[i] is -1, a LATCH reading state bit gateA[i]. */
  gateA: Int32Array;
  gateB: Int32Array;
  /** After all gates: newState[sampleState[j]] = slot sampleSlot[j]. */
  sampleState: Int32Array;
  sampleSlot: Int32Array;
  outputSlots: Int32Array;
  /** Deepest REF nesting inside the circuit; 0 when it has no REF. */
  height: number;
}

function run(
  program: Program,
  state: readonly Bit[],
  inputs: readonly Bit[],
  slots: Uint8Array,
): BeatResult {
  const { nIn, gateA, gateB, sampleState, sampleSlot, outputSlots } = program;
  slots[0] = 0;
  slots[1] = 1;
  for (let i = 0; i < nIn; i++) slots[2 + i] = inputs[i] ?? 0;
  const base = 2 + nIn;
  for (let i = 0; i < gateA.length; i++) {
    const a = gateA[i] ?? 0;
    const b = gateB[i] ?? 0;
    slots[base + i] =
      b < 0 ? (state[a] ?? 0) : 1 - ((slots[a] ?? 0) & (slots[b] ?? 0));
  }
  const newState = state.slice();
  for (let j = 0; j < sampleState.length; j++) {
    newState[sampleState[j] ?? 0] = toBit(slots[sampleSlot[j] ?? 0]);
  }
  return {
    newState,
    outputs: Array.from(outputSlots, (slot) => toBit(slots[slot])),
  };
}

function compile(
  netlist: Netlist,
  resolve: CircuitResolver,
  limits: EvalLimits,
): Program {
  assertLimits(limits);
  return new Compiler(resolve, limits).build(netlist, 0, undefined);
}

/**
 * Compiles each distinct REF target once, into a program over its own slots, and copies that
 * program in wherever the target is used. Inlining every use from scratch would cost REF depth ×
 * REF width per gate, so a short closure could stall the evaluator well inside its limits (TAP-02 §7.1).
 */
class Compiler {
  /** Compiled REF targets by refKey. */
  private readonly programs = new Map<string, Program>();
  /** Gates of the flattened circuit counted so far, in evaluation order: the number maxGates bounds. */
  private gates = 0;

  constructor(
    private readonly resolve: CircuitResolver,
    private readonly limits: EvalLimits,
  ) {}

  /**
   * Compiles `circuit`, which sits `depth` REFs below the root; `ref` names it in errors and is
   * undefined for the root. Checks run in the processor's order: pins, then each record, then
   * output count, then LATCH ranges.
   */
  build(circuit: Netlist, depth: number, ref: CircuitRef | undefined): Program {
    const { nIn, nOut, elements } = circuit;
    const where = (): string => (ref === undefined ? "circuit" : refLabel(ref));
    if (!(nOut >= 1))
      throw new NetlistError("no outputs", `${where()} has no outputs`);
    if (!isPinCount(nIn, 0) || !isPinCount(nOut, 1)) {
      throw new NetlistError(
        "too many pins",
        `${where()} has nIn ${nIn} and nOut ${nOut}; the limit is ${MAX_PINS}`,
      );
    }

    const writer = new ProgramWriter(nIn);
    const latches: { element: number; d: number; stateIndex: number }[] = [];
    let height = 0;

    elements.forEach((element, index) => {
      const firstOut = writer.signalCount;
      switch (element.op) {
        case "NAND": {
          const future = [element.a, element.b].find(
            (signal) => !isSignalBelow(signal, firstOut),
          );
          if (future !== undefined) {
            throw new NetlistError(
              "NAND: future signal",
              `${where()}, element ${index}: NAND reads signal ${future} before it exists`,
              { element: index },
            );
          }
          this.count(1);
          writer.nand(element.a, element.b);
          break;
        }
        case "LATCH":
          this.count(1);
          latches.push({
            element: index,
            d: element.d,
            stateIndex: writer.latch(),
          });
          break;
        case "REF": {
          const future = element.ins.find(
            (signal) => !isSignalBelow(signal, firstOut),
          );
          if (future !== undefined) {
            throw new NetlistError(
              "REF: future signal",
              `${where()}, element ${index}: REF feeds signal ${future} before it exists`,
              { element: index },
            );
          }
          const child = this.target(element, index, depth, where);
          height = Math.max(height, child.height + 1);
          writer.instantiate(child, element.ins);
          break;
        }
      }
    });

    const total = writer.signalCount;
    if (total - 2 - nIn < nOut) {
      throw new NetlistError(
        "too few signals for outputs",
        `${where()} has ${nOut} outputs but its elements produce only ${total - 2 - nIn} signals`,
      );
    }
    for (const latch of latches) {
      if (!isSignalBelow(latch.d, total)) {
        throw new NetlistError(
          "LATCH d out of range",
          `${where()}, element ${latch.element}: LATCH samples signal ${latch.d}, beyond the last signal ${total - 1}`,
          { element: latch.element },
        );
      }
      writer.sample(latch.stateIndex, latch.d);
    }
    return writer.finish(nOut, height);
  }

  /** The program for a REF's target: compiled on first use, and charged its gates on every later one. */
  private target(
    element: RefElement,
    index: number,
    depth: number,
    where: () => string,
  ): Program {
    const ref = { cpu: element.cpu, id: element.id };
    if (depth + 1 > this.limits.maxDepth) throw this.tooDeep(ref);
    const key = refKey(ref);
    const known = this.programs.get(key);
    if (known !== undefined) {
      assertRefPins(
        element,
        index,
        known.nIn,
        known.outputSlots.length,
        ref,
        where,
      );
      if (depth + 1 + known.height > this.limits.maxDepth) {
        throw this.tooDeep(ref);
      }
      this.count(known.gateA.length);
      return known;
    }
    const target = this.resolve(ref);
    if (target === undefined) {
      throw new EvaluationError(
        "UNRESOLVED_REF",
        `REF target ${refLabel(ref)} is not loaded`,
        { ref },
      );
    }
    assertRefPins(element, index, target.nIn, target.nOut, ref, where);
    const program = this.build(target, depth + 1, ref);
    this.programs.set(key, program);
    return program;
  }

  private count(gates: number): void {
    this.gates += gates;
    if (this.gates > this.limits.maxGates) {
      throw new EvaluationError(
        "GATE_LIMIT",
        `the circuit flattens to more than ${this.limits.maxGates} gates`,
      );
    }
  }

  private tooDeep(ref: CircuitRef): EvaluationError {
    return new EvaluationError(
      "DEPTH_LIMIT",
      `REF nesting is deeper than ${this.limits.maxDepth} levels at ${refLabel(ref)}`,
      { ref },
    );
  }
}

/** One circuit's program while it is compiled: its gates, LATCH samples and the slot of each signal. */
class ProgramWriter {
  private readonly gateA: number[] = [];
  private readonly gateB: number[] = [];
  private readonly sampleState: number[] = [];
  private readonly sampleSlot: number[] = [];
  /** Slot of every signal the elements have produced so far, in signal order. */
  private readonly produced: number[] = [];
  private nState = 0;

  constructor(private readonly nIn: number) {}

  get signalCount(): number {
    return 2 + this.nIn + this.produced.length;
  }

  nand(a: number, b: number): void {
    this.produced.push(this.addGate(this.slotOf(a), this.slotOf(b)));
  }

  /** Adds a LATCH and returns the state bit it reads. */
  latch(): number {
    const stateIndex = this.nState;
    this.produced.push(this.addGate(stateIndex, -1));
    this.nState += 1;
    return stateIndex;
  }

  /**
   * Copies a compiled REF target in, with its inputs bound to the slots of `ins` and its state
   * block placed after the state this circuit has so far (TAP-02 §4). Its outputs become this
   * circuit's next signals.
   */
  instantiate(child: Program, ins: readonly number[]): void {
    const inputSlots = ins.map((signal) => this.slotOf(signal));
    const firstGate = 2 + this.nIn + this.gateA.length;
    const firstChildGate = 2 + child.nIn;
    const slot = (childSlot: number): number => {
      if (childSlot < 2) return childSlot;
      if (childSlot < firstChildGate) return inputSlots[childSlot - 2] ?? 0;
      return firstGate + childSlot - firstChildGate;
    };
    const stateBase = this.nState;
    for (let i = 0; i < child.gateA.length; i++) {
      const a = child.gateA[i] ?? 0;
      const b = child.gateB[i] ?? 0;
      this.gateA.push(b < 0 ? stateBase + a : slot(a));
      this.gateB.push(b < 0 ? -1 : slot(b));
    }
    for (let j = 0; j < child.sampleState.length; j++) {
      this.sampleState.push(stateBase + (child.sampleState[j] ?? 0));
      this.sampleSlot.push(slot(child.sampleSlot[j] ?? 0));
    }
    for (const output of child.outputSlots) this.produced.push(slot(output));
    this.nState += child.nState;
  }

  /** newState[stateIndex] takes the value of `signal` after every gate has run. */
  sample(stateIndex: number, signal: number): void {
    this.sampleState.push(stateIndex);
    this.sampleSlot.push(this.slotOf(signal));
  }

  finish(nOut: number, height: number): Program {
    return {
      nIn: this.nIn,
      nState: this.nState,
      slotCount: 2 + this.nIn + this.gateA.length,
      gateA: Int32Array.from(this.gateA),
      gateB: Int32Array.from(this.gateB),
      sampleState: Int32Array.from(this.sampleState),
      sampleSlot: Int32Array.from(this.sampleSlot),
      outputSlots: Int32Array.from(this.produced.slice(-nOut)),
      height,
    };
  }

  /** Constants and inputs sit in the slot with their own number; produced signals are looked up. */
  private slotOf(signal: number): number {
    if (signal < 2 + this.nIn) return signal;
    const slot = this.produced[signal - 2 - this.nIn];
    if (slot === undefined) {
      throw new RangeError(
        `signal ${signal} has no slot; the netlist checks should have rejected it`,
      );
    }
    return slot;
  }

  private addGate(a: number, b: number): number {
    this.gateA.push(a);
    this.gateB.push(b);
    return 2 + this.nIn + this.gateA.length - 1;
  }
}

function assertRefPins(
  element: RefElement,
  index: number,
  nIn: number,
  nOut: number,
  ref: CircuitRef,
  where: () => string,
): void {
  if (
    element.ins.length !== element.nIns ||
    nIn !== element.nIns ||
    nOut !== element.nOuts
  ) {
    throw new NetlistError(
      "REF: pin mismatch",
      `${where()}, element ${index}: REF passes ${element.ins.length} inputs and takes ${element.nOuts} outputs, but ${refLabel(ref)} has ${nIn} inputs and ${nOut} outputs`,
      { element: index },
    );
  }
}

function assertCombinational(program: Program): void {
  if (program.nState > 0) {
    throw new EvaluationError(
      "STATEFUL",
      `has latch: use step (the circuit keeps ${program.nState} state bits, so evaluate it with beat and explicit state)`,
    );
  }
}

function assertVector(
  bits: readonly Bit[],
  expected: number,
  name: string,
): void {
  if (bits.length !== expected) {
    throw new EvaluationError(
      "INVALID_ARGUMENT",
      `${name} has ${bits.length} bits; the circuit needs exactly ${expected}`,
    );
  }
  bits.forEach((bit, i) => {
    if (bit !== 0 && bit !== 1) {
      throw new EvaluationError(
        "INVALID_ARGUMENT",
        `${name}[${i}] must be 0 or 1, got ${String(bit)}`,
      );
    }
  });
}

function assertLimits(limits: EvalLimits): void {
  if (!Number.isInteger(limits.maxDepth) || limits.maxDepth < 0) {
    throw new EvaluationError(
      "INVALID_ARGUMENT",
      `maxDepth must be a non-negative integer, got ${limits.maxDepth}`,
    );
  }
  if (!Number.isInteger(limits.maxGates) || limits.maxGates < 0) {
    throw new EvaluationError(
      "INVALID_ARGUMENT",
      `maxGates must be a non-negative integer, got ${limits.maxGates}`,
    );
  }
}

function toBit(value: number | undefined): Bit {
  return value === 1 ? 1 : 0;
}
