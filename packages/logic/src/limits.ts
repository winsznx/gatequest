/**
 * Educational bounds (PRD §11.1). TapeOut accepts far larger circuits; these keep
 * every truth table small enough to enumerate on each edit.
 */
export const CIRCUIT_LIMITS = {
  nodes: 256,
  inputs: 8,
  outputs: 8,
  moduleInputs: 8,
} as const;

/** TAP-02 REF records store nIns and nOuts in one byte each. */
export const MAX_MODULE_PINS = 255;
