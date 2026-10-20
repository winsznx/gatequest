"use client";

import type { Bit, ChainEvaluation, CircuitRef } from "@gatequest/tapeout";
import { useEffect, useRef, useState } from "react";
import { getReader } from "./chain";
import type { ChainRead } from "./machine-state";
import { explainReadFailure } from "./read-failure";

export interface ChainReadController {
  read: ChainRead;
  /**
   * Evaluates `target` on X Layer for these inputs. Any read still in flight is
   * aborted, so a slow answer for old inputs can never replace a newer one.
   */
  request: (target: CircuitRef, inputs: readonly Bit[], nOut?: number) => void;
  /** Aborts the read in flight and returns to idle, e.g. when a module is swapped out. */
  cancel: () => void;
}

/** A single-row `eval`, started from an event handler (a toggle, an install), never from an effect. */
export function useChainRead(): ChainReadController {
  const [read, setRead] = useState<ChainRead>({ status: "idle" });
  const inFlight = useRef<AbortController | null>(null);

  // Next keeps visited routes alive inside <Activity>; hiding one runs this
  // cleanup, so a read it aborts must not be left looking pending on return.
  useEffect(
    () => () => {
      if (!inFlight.current) return;
      inFlight.current.abort();
      inFlight.current = null;
      setRead((current) =>
        current.status === "pending" ? { status: "idle" } : current,
      );
    },
    [],
  );

  function cancel(): void {
    inFlight.current?.abort();
    inFlight.current = null;
    setRead({ status: "idle" });
  }

  function request(
    target: CircuitRef,
    inputs: readonly Bit[],
    nOut?: number,
  ): void {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    const bits = [...inputs];
    const started = performance.now();
    setRead({ status: "pending", inputs: bits, startedAt: Date.now() });

    getReader()
      .evaluate(target, bits, {
        signal: controller.signal,
        ...(nOut === undefined ? {} : { nOut }),
      })
      .then((evaluation: ChainEvaluation) => {
        if (controller.signal.aborted) return;
        setRead({
          status: "done",
          inputs: bits,
          evaluation,
          elapsedMs: performance.now() - started,
        });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setRead({
          status: "error",
          inputs: bits,
          ...explainReadFailure(error),
        });
      })
      .finally(() => {
        if (inFlight.current === controller) inFlight.current = null;
      });
  }

  return { read, request, cancel };
}

export type ChainTable =
  | { status: "idle" }
  | { status: "pending"; startedAt: number }
  | {
      status: "done";
      rows: ChainEvaluation[];
      /** Milliseconds from the request to the last answer, measured in this browser. */
      elapsedMs: number;
    }
  | { status: "error"; code: string; message: string; retryable: boolean };

export interface ChainTableController {
  table: ChainTable;
  /** Reads every row in `rows` at one block (Multicall3 batches). */
  request: (
    target: CircuitRef,
    rows: readonly (readonly Bit[])[],
    nOut?: number,
  ) => void;
  cancel: () => void;
}

/** A whole truth table from X Layer, for reference comparisons and module pages. */
export function useChainTable(): ChainTableController {
  const [table, setTable] = useState<ChainTable>({ status: "idle" });
  const inFlight = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      if (!inFlight.current) return;
      inFlight.current.abort();
      inFlight.current = null;
      setTable((current) =>
        current.status === "pending" ? { status: "idle" } : current,
      );
    },
    [],
  );

  function cancel(): void {
    inFlight.current?.abort();
    inFlight.current = null;
    setTable({ status: "idle" });
  }

  function request(
    target: CircuitRef,
    rows: readonly (readonly Bit[])[],
    nOut?: number,
  ): void {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    const started = performance.now();
    setTable({ status: "pending", startedAt: Date.now() });

    getReader()
      .evaluateMany(target, rows, {
        signal: controller.signal,
        ...(nOut === undefined ? {} : { nOut }),
      })
      .then((evaluations) => {
        if (controller.signal.aborted) return;
        setTable({
          status: "done",
          rows: evaluations,
          elapsedMs: performance.now() - started,
        });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setTable({ status: "error", ...explainReadFailure(error) });
      })
      .finally(() => {
        if (inFlight.current === controller) inFlight.current = null;
      });
  }

  return { table, request, cancel };
}
