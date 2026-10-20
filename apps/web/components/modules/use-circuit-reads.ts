"use client";

import {
  type Address,
  type CircuitClosure,
  type CircuitInfo,
  type CircuitRef,
  indexToBits,
  NetlistError,
} from "@gatequest/tapeout";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { getReader } from "@/lib/chain";
import { explainReadFailure } from "@/lib/read-failure";
import { type ChainTable, useChainTable } from "@/lib/use-chain-read";

/** Full truth tables are read for up to 6 inputs: 64 rows, two Multicall3 batches at one block. */
export const MAX_TABLE_INPUTS = 6;

export type ReadStep<T> =
  | { status: "pending" }
  | { status: "done"; value: T }
  | { status: "failed"; code: string; message: string; retryable: boolean };

export interface CircuitReads {
  /** factory.isCPU(cpu). Nothing else is read from a processor the factory has not registered. */
  registration: ReadStep<boolean>;
  info: ReadStep<CircuitInfo>;
  /** The netlist and, through REF, every circuit it reaches. */
  closure: ReadStep<CircuitClosure>;
  owner: ReadStep<Address>;
  table: ChainTable;
  /** Reads everything again, for the retry buttons. */
  retry: () => void;
  /** Reads every truth-table row again, at the latest block. */
  readTable: () => void;
}

interface Steps {
  registration: ReadStep<boolean>;
  info: ReadStep<CircuitInfo>;
  closure: ReadStep<CircuitClosure>;
  owner: ReadStep<Address>;
}

const PENDING: Steps = {
  registration: { status: "pending" },
  info: { status: "pending" },
  closure: { status: "pending" },
  owner: { status: "pending" },
};

/** eval answers for circuits without state; a truth table is read whole for small ones only. */
export function canReadTable(info: CircuitInfo): boolean {
  return info.nState === 0 && info.nIn <= MAX_TABLE_INPUTS;
}

function failure(error: unknown): ReadStep<never> {
  // A stored netlist that does not decode is a fact about the circuit, not a network failure.
  if (error instanceof NetlistError) {
    return {
      status: "failed",
      code: "NETLIST_UNREADABLE",
      message: `The netlist stored for this circuit does not decode as TAP-02: ${error.message}.`,
      retryable: false,
    };
  }
  return { status: "failed", ...explainReadFailure(error) };
}

/**
 * Everything the circuit page reads from X Layer for one circuit. Reads start when the page
 * mounts and again when it is shown after being kept in the background, and every answer for an
 * earlier run is dropped. Mount the page with a key per circuit, so a new circuit starts clean.
 */
export function useCircuitReads(ref: CircuitRef): CircuitReads {
  const [steps, setSteps] = useState<Steps>(PENDING);
  const { table, request: requestTable, cancel: cancelTable } = useChainTable();
  /** Bumped by every run and by unmounting; a callback whose run is no longer current does nothing. */
  const run = useRef(0);

  function readRows(info: CircuitInfo): void {
    const rows = Array.from({ length: 2 ** info.nIn }, (_, index) =>
      indexToBits(index, info.nIn),
    );
    requestTable(ref, rows, info.nOut);
  }

  function start(): void {
    run.current += 1;
    const mine = run.current;
    const current = (): boolean => run.current === mine;
    const update = (patch: Partial<Steps>): void => {
      if (current()) setSteps((previous) => ({ ...previous, ...patch }));
    };
    const reader = getReader();

    reader.isRegisteredCpu(ref.cpu).then(
      (registered) => {
        update({ registration: { status: "done", value: registered } });
        if (!registered || !current()) return;
        reader.getOwner(ref).then(
          (owner) => update({ owner: { status: "done", value: owner } }),
          (error: unknown) => update({ owner: failure(error) }),
        );
        reader.getCircuitInfo(ref).then(
          (info) => {
            update({ info: { status: "done", value: info } });
            if (!current()) return;
            if (canReadTable(info)) readRows(info);
            reader.loadClosure(ref).then(
              (closure) =>
                update({ closure: { status: "done", value: closure } }),
              (error: unknown) => update({ closure: failure(error) }),
            );
          },
          (error: unknown) => {
            const failed = failure(error);
            update({ info: failed, closure: failed });
          },
        );
      },
      (error: unknown) => update({ registration: failure(error) }),
    );
  }

  const startOnShow = useEffectEvent(start);

  useEffect(() => {
    startOnShow();
    return () => {
      run.current += 1;
    };
  }, []);

  function retry(): void {
    cancelTable();
    setSteps(PENDING);
    start();
  }

  function readTable(): void {
    if (steps.info.status === "done" && canReadTable(steps.info.value)) {
      readRows(steps.info.value);
    }
  }

  return { ...steps, table, retry, readTable };
}
