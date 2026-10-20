"use client";

import {
  GATEQUEST_PROCESSOR,
  resolveCuratedCircuit,
  type SeededComposition,
} from "@gatequest/content";
import type { CircuitClosure } from "@gatequest/tapeout";
import { useState } from "react";
import { curatedAt } from "@/components/publish/quote-summary";
import { getReader } from "@/lib/chain";
import { explainReadFailure } from "@/lib/read-failure";
import { checkSeededParent, type SeedVerdict } from "@/lib/seeded-run";

export type PassedSeed = Extract<SeedVerdict, { ok: true }>;

export type SeededParentCheck =
  | { status: "idle" }
  | { status: "checking" }
  /** X Layer answered, and the parent is not what GateQuest pinned. */
  | { status: "refused"; problems: string[] }
  /** X Layer did not answer the reads. */
  | { status: "unread"; message: string; retryable: boolean }
  | { status: "passed"; verdict: PassedSeed };

export interface SeededParent {
  check: SeededParentCheck;
  /**
   * Reads the parent and everything it REFs from X Layer and checks them against the pinned
   * seed; `onPassed` runs only when every check passed. Does nothing without a seed.
   */
  run: (onPassed: (verdict: PassedSeed) => void) => void;
}

/**
 * The checks a guest's run of a mission's prepublished parent waits for, or none for a mission
 * without one. Started from a click, never on load.
 */
export function useSeededParent(
  seed: SeededComposition | null,
  machine: { nIn: number; nOut: number },
): SeededParent {
  const [check, setCheck] = useState<SeededParentCheck>({ status: "idle" });

  async function read(
    parent: SeededComposition,
    onPassed: (verdict: PassedSeed) => void,
  ): Promise<void> {
    setCheck({ status: "checking" });
    let closure: CircuitClosure;
    try {
      closure = await getReader().loadClosure({
        cpu: parent.cpu,
        id: BigInt(parent.circuitId),
      });
    } catch (error) {
      const { message, retryable } = explainReadFailure(error);
      setCheck({ status: "unread", message, retryable });
      return;
    }
    const verdict = checkSeededParent({
      seed: parent,
      processor: GATEQUEST_PROCESSOR,
      machine,
      closure,
      curatedAt,
      resolveCurated: resolveCuratedCircuit,
    });
    if (!verdict.ok) {
      setCheck({ status: "refused", problems: verdict.problems });
      return;
    }
    setCheck({ status: "passed", verdict });
    onPassed(verdict);
  }

  return {
    check,
    run: (onPassed) => {
      if (seed !== null && check.status !== "checking") {
        void read(seed, onPassed);
      }
    },
  };
}
