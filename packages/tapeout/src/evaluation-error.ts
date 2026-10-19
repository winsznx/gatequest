import type { CircuitRef } from "./types";

export type EvaluationErrorCode =
  /** REF nesting deeper than EvalLimits.maxDepth, or a resolver that loops back on itself. */
  | "DEPTH_LIMIT"
  /** More flattened NAND + LATCH gates than EvalLimits.maxGates. */
  | "GATE_LIMIT"
  /** The resolver did not know a REF target; `ref` names it. */
  | "UNRESOLVED_REF"
  /** A combinational-only entry point was given a circuit with state, as `eval` would revert. */
  | "STATEFUL"
  /** Inputs, state or limits of the wrong size or shape. */
  | "INVALID_ARGUMENT";

/** Local evaluation could not run. Structural problems with the netlist throw NetlistError instead. */
export class EvaluationError extends Error {
  readonly code: EvaluationErrorCode;
  readonly ref?: CircuitRef;

  constructor(
    code: EvaluationErrorCode,
    message: string,
    options: { ref?: CircuitRef } = {},
  ) {
    super(message);
    this.name = "EvaluationError";
    this.code = code;
    this.ref = options.ref;
  }
}
