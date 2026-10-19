import { EvaluationError } from "./evaluation-error";
import { refKey, refLabel } from "./ref-key";
import type { CircuitResolver, Netlist } from "./types";

export interface FlatStats {
  nState: number;
  gateCount: number;
  /** A REF below loops back to a circuit that contains it. Only reported with `unresolved: "skip"`. */
  cyclic: boolean;
}

/**
 * nState and gateCount flattened through REFs, as circuitInfo reports them. Results are memoised per
 * circuit so a sub-circuit used many times is counted once and never expanded: a short chain of
 * REFs can describe exponentially many gates. With `unresolved: "skip"`, unknown REF targets and
 * REFs that loop back count as zero, so the result is a lower bound; a loop sets `cyclic`.
 */
export function flattenStats(
  netlist: Netlist,
  resolve: CircuitResolver | undefined,
  unresolved: "throw" | "skip",
  memo: Map<string, FlatStats> = new Map(),
): FlatStats {
  const visiting = new Set<string>();

  const visit = (circuit: Netlist): FlatStats => {
    let nState = 0;
    let gateCount = 0;
    let cyclic = false;
    for (const element of circuit.elements) {
      if (element.op !== "REF") {
        gateCount += 1;
        if (element.op === "LATCH") nState += 1;
        continue;
      }
      const ref = { cpu: element.cpu, id: element.id };
      const key = refKey(ref);
      let child = memo.get(key);
      if (child === undefined) {
        if (visiting.has(key)) {
          if (unresolved === "skip") {
            cyclic = true;
            continue;
          }
          throw new EvaluationError(
            "DEPTH_LIMIT",
            `REF cycle: ${refLabel(ref)} reaches itself`,
            { ref },
          );
        }
        const target = resolve?.(ref);
        if (target === undefined) {
          if (unresolved === "throw") {
            throw new EvaluationError(
              "UNRESOLVED_REF",
              `REF target ${refLabel(ref)} is not loaded`,
              { ref },
            );
          }
          continue;
        }
        visiting.add(key);
        child = visit(target);
        visiting.delete(key);
        memo.set(key, child);
      }
      nState += child.nState;
      gateCount += child.gateCount;
      cyclic ||= child.cyclic;
    }
    return { nState, gateCount, cyclic };
  };

  return visit(netlist);
}
