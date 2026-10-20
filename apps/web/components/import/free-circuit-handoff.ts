import type { Circuit } from "@gatequest/logic";

/** The sessionStorage key the free workshop (/play/free) reads an incoming circuit from. */
export const FREE_CIRCUIT_KEY = "gatequest:free-circuit";

export const FREE_WORKSHOP_HREF = "/play/free";

export interface CvImportOrigin {
  kind: "cv-import";
  fileName: string;
  scopeName: string;
}

/** The JSON stored under FREE_CIRCUIT_KEY, and the body of a GateQuest JSON download. */
export interface FreeCircuitPayload {
  circuit: Circuit;
  origin: CvImportOrigin;
}

export function freeCircuitPayload(
  circuit: Circuit,
  fileName: string,
  scopeName: string,
): FreeCircuitPayload {
  return { circuit, origin: { kind: "cv-import", fileName, scopeName } };
}

/**
 * Stores the circuit for the workshop. Returns false when this browser refuses session
 * storage (blocked site data, a full quota), so the caller can say so instead of navigating.
 */
export function handOffToWorkshop(payload: FreeCircuitPayload): boolean {
  try {
    window.sessionStorage.setItem(FREE_CIRCUIT_KEY, JSON.stringify(payload));
    return true;
  } catch (error) {
    if (error instanceof DOMException || error instanceof TypeError) {
      return false;
    }
    throw error;
  }
}
