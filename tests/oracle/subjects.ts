/**
 * The code under test, reached only through each package's public entry point.
 * The root workspace does not depend on the packages by name, so the specifiers
 * are relative; this is the one place to change if that ever happens.
 */
import type { Circuit, CompileResult } from "../../packages/logic/src/index";
import * as logic from "../../packages/logic/src/index";
import type {
  CircuitResolver,
  Element,
} from "../../packages/tapeout/src/index";
import * as tapeout from "../../packages/tapeout/src/index";

export type {
  Circuit,
  CircuitNode,
  CompileResult,
  ModuleBinding,
  PinRef,
  Wire,
} from "../../packages/logic/src/index";
export type {
  CircuitRef,
  CircuitResolver,
  Element,
  Netlist,
  ResolvedCircuit,
} from "../../packages/tapeout/src/index";
export { logic, tapeout };

export type CompiledDraft = Extract<CompileResult, { ok: true }>;

export class CompileFailedError extends Error {
  override name = "CompileFailedError";
}

export const NO_CHILDREN: CircuitResolver = () => undefined;

export function compileOrThrow(circuit: Circuit, label: string): CompiledDraft {
  const result = logic.compile(circuit);
  if (!result.ok) {
    const issues = result.issues
      .map((issue) => `${issue.severity} ${issue.code}: ${issue.message}`)
      .join("; ");
    throw new CompileFailedError(
      `${label}: logic.compile rejected the circuit: ${issues}`,
    );
  }
  return result;
}

/** Addresses compare case-insensitively; everything else must match exactly. */
export function normalizeElements(elements: readonly Element[]): Element[] {
  return elements.map((element) =>
    element.op === "REF"
      ? {
          ...element,
          cpu: lowercaseAddress(element.cpu),
          ins: [...element.ins],
        }
      : { ...element },
  );
}

function lowercaseAddress(address: `0x${string}`): `0x${string}` {
  return `0x${address.slice(2).toLowerCase()}`;
}
