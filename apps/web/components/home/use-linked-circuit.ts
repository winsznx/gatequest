"use client";

import type { MachineDefinition } from "@gatequest/content";
import {
  type Address,
  type Bit,
  type CircuitInfo,
  type CircuitRef,
  NetlistError,
} from "@gatequest/tapeout";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { localTruthTable } from "@/components/modules/circuit-analysis";
import { getReader } from "@/lib/chain";
import { allInputRows, fitsMachine, moduleRef } from "@/lib/module-machine";
import { explainReadFailure, type ReadFailure } from "@/lib/read-failure";
import { type ChainTable, useChainTable } from "@/lib/use-chain-read";

export interface LinkedCircuitTarget {
  cpu: Address;
  /** Decimal string. */
  circuitId: string;
}

type Failure = { status: "failed" } & Pick<
  ReadFailure,
  "message" | "retryable"
>;

type Identity =
  | { status: "reading" }
  | Failure
  | { status: "unregistered" }
  | { status: "read"; info: CircuitInfo; owner: Address };

/**
 * This browser's own truth table for the circuit: the netlist X Layer returned, run by
 * GateQuest's TAP-02 evaluator. It is the local preview, so it never comes from eval.
 */
export type LocalTable =
  | { status: "reading" }
  | Failure
  | { status: "done"; truthTable: Bit[][] };

/** A circuit named by a link, read from X Layer step by step: who it is, its netlist, every row. */
export type LinkedCircuit =
  | { status: "reading" }
  | Failure
  /** The address is not a processor the TapeOut factory registered. */
  | { status: "unregistered" }
  /** Its pins or state do not fit the machine, so nothing more was read. */
  | { status: "unfit"; info: CircuitInfo; owner: Address }
  | {
      status: "read";
      info: CircuitInfo;
      owner: Address;
      local: LocalTable;
      /** X Layer's answer for every row, read at one block: the chain side only. */
      table: ChainTable;
    };

export interface LinkedCircuitController {
  /** Null when no link names a circuit. */
  linked: LinkedCircuit | null;
  /** Reads again what failed: the whole circuit, its netlist, or its rows on X Layer. */
  retry: () => void;
}

function failed(error: unknown): Failure {
  if (error instanceof NetlistError) {
    return {
      status: "failed",
      message: `The netlist stored for this circuit does not decode as TAP-02: ${error.message}.`,
      retryable: false,
    };
  }
  const { message, retryable } = explainReadFailure(error);
  return { status: "failed", message, retryable };
}

/**
 * Registration, circuitInfo and owner go out together. A processor the factory never
 * registered is reported as such even if its other reads failed, since that is the cause.
 */
async function readIdentity(ref: CircuitRef): Promise<Identity> {
  const reader = getReader();
  const [registered, info, owner] = await Promise.allSettled([
    reader.isRegisteredCpu(ref.cpu),
    reader.getCircuitInfo(ref),
    reader.getOwner(ref),
  ]);
  if (registered.status === "fulfilled" && !registered.value) {
    return { status: "unregistered" };
  }
  if (registered.status === "rejected") return failed(registered.reason);
  if (info.status === "rejected") return failed(info.reason);
  if (owner.status === "rejected") return failed(owner.reason);
  return { status: "read", info: info.value, owner: owner.value };
}

/** Reads the netlist and every circuit it REFs, then works out every row in this browser. */
async function readLocalTable(ref: CircuitRef): Promise<LocalTable> {
  const closure = await getReader().loadClosure(ref);
  const computed = localTruthTable(closure);
  return computed.ok
    ? { status: "done", truthTable: computed.value }
    : {
        status: "failed",
        message: `This browser could not evaluate the netlist: ${computed.reason}`,
        retryable: false,
      };
}

/**
 * Loads the circuit a ?cpu=&id= link names: identity first, then, if it fits the machine,
 * its netlist (for the local preview) and every row on X Layer (for the X Layer answers),
 * side by side. Answers that arrive after a retry, a hide or an unmount are dropped.
 */
export function useLinkedCircuit(
  target: LinkedCircuitTarget | null,
  machine: MachineDefinition,
): LinkedCircuitController {
  const rows = useChainTable();
  const [identity, setIdentity] = useState<Identity>({ status: "reading" });
  const [local, setLocal] = useState<LocalTable>({ status: "reading" });
  const attempt = useRef(0);
  /** Set once the first read has started; a later run of the effect is a re-show. */
  const opened = useRef(false);

  function readRows(ref: CircuitRef, info: CircuitInfo): void {
    rows.request(ref, allInputRows(info.nIn), info.nOut);
  }

  function readLocal(ref: CircuitRef, ticket: number): void {
    readLocalTable(ref)
      .then((next) => {
        if (attempt.current === ticket) setLocal(next);
      })
      .catch((error: unknown) => {
        if (attempt.current === ticket) setLocal(failed(error));
      });
  }

  /** Reads everything from the start: on opening the link, and when Retry is pressed. */
  function load(): void {
    if (target === null) return;
    attempt.current += 1;
    const ticket = attempt.current;
    const ref = moduleRef(target);
    if (rows.table.status !== "idle") rows.cancel();
    if (identity.status !== "reading") setIdentity({ status: "reading" });
    if (local.status !== "reading") setLocal({ status: "reading" });
    readIdentity(ref)
      .then((next) => {
        if (attempt.current !== ticket) return;
        setIdentity(next);
        if (next.status === "read" && fitsMachine(machine, next.info)) {
          readRows(ref, next.info);
          readLocal(ref, ticket);
        }
      })
      .catch((error: unknown) => {
        if (attempt.current === ticket) setIdentity(failed(error));
      });
  }

  /**
   * Next hides a visited route in <Activity> and shows it again later, running this effect
   * each time. Showing it again only finishes the reads the hide cut short: what was
   * already read stays on screen and is not asked for again.
   */
  const readOnShow = useEffectEvent((): void => {
    if (target === null) return;
    if (!opened.current) {
      opened.current = true;
      load();
      return;
    }
    if (identity.status === "reading") {
      load();
      return;
    }
    if (identity.status !== "read" || !fitsMachine(machine, identity.info)) {
      return;
    }
    attempt.current += 1;
    const ref = moduleRef(target);
    if (local.status === "reading") readLocal(ref, attempt.current);
    if (rows.table.status === "idle") readRows(ref, identity.info);
  });

  // Opening a link, or coming back to it, is the only cause of these reads: no click or
  // toggle starts them. The bench is keyed by its link, so a new link starts a new hook.
  useEffect(() => {
    readOnShow();
    return () => {
      attempt.current += 1;
    };
  }, []);

  /**
   * Reads again only what failed, so a circuit already in the bay stays there while its
   * X Layer rows are asked for again.
   */
  function retry(): void {
    if (target === null) return;
    if (identity.status !== "read") {
      load();
      return;
    }
    if (!fitsMachine(machine, identity.info)) return;
    const ref = moduleRef(target);
    if (local.status === "failed") {
      attempt.current += 1;
      setLocal({ status: "reading" });
      readLocal(ref, attempt.current);
    }
    if (rows.table.status === "error" || rows.table.status === "idle") {
      readRows(ref, identity.info);
    }
  }

  if (target === null) return { linked: null, retry };
  switch (identity.status) {
    case "reading":
    case "failed":
    case "unregistered":
      return { linked: identity, retry };
    case "read":
      return {
        linked: fitsMachine(machine, identity.info)
          ? {
              status: "read",
              info: identity.info,
              owner: identity.owner,
              local,
              table: rows.table,
            }
          : { status: "unfit", info: identity.info, owner: identity.owner },
        retry,
      };
  }
}
