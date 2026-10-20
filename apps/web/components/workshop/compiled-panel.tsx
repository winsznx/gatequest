"use client";

import { resolveCuratedCircuit } from "@gatequest/content";
import {
  type Circuit,
  type CompileResult,
  compile,
  verifyCompiled,
} from "@gatequest/logic";
import { indexToBits, packBits } from "@gatequest/tapeout";
import type { ReactElement, ReactNode } from "react";
import { HexValue } from "@/components/ui/hex-value";
import { IconPass } from "@/components/ui/icons";
import { Notice } from "@/components/ui/notice";
import { Panel } from "@/components/ui/panel";
import { joinWords } from "@/lib/hints";

const ISSUES_SHOWN = 3;

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** "2 REF records, 74 bytes": only the kinds of element the netlist has. */
function contents(compiled: CompiledCircuit): string {
  const parts = [
    compiled.refCount > 0
      ? count(compiled.refCount, "REF record", "REF records")
      : null,
    compiled.nandCount > 0
      ? count(compiled.nandCount, "NAND gate", "NAND gates")
      : null,
    count((compiled.bytes.length - 2) / 2, "byte", "bytes"),
  ].filter((part) => part !== null);
  return `${parts.join(", ")}.`;
}

export type CompiledCircuit = Extract<CompileResult, { ok: true }>;

interface CompiledPanelProps {
  circuit: Circuit;
  /** What the panel's closing statement calls the board: "composition", "circuit". */
  noun: string;
  /**
   * What to offer for a board that compiled and whose bytes matched it on every row, such as
   * publishing it. Without it the panel says the board runs only in this browser.
   */
  publishing?: (compiled: CompiledCircuit) => ReactNode;
  /** Why there is no publishing, said in place of "runs only in your browser". */
  unavailable?: string;
  children?: ReactNode;
}

/**
 * The board compiled to TAP-02 netlist bytes, then checked against itself: every row of
 * the semantic graph is compared with GateQuest's own TAP-02 evaluator (@gatequest/tapeout)
 * running the compiled bytes, in this browser. Nothing here is read from or sent to X Layer.
 */
export function CompiledPanel({
  circuit,
  noun,
  publishing,
  unavailable,
  children,
}: CompiledPanelProps): ReactElement {
  const compiled = compile(circuit);
  const check = compiled.ok
    ? verifyCompiled(circuit, compiled, resolveCuratedCircuit)
    : null;
  const rows = compiled.ok ? 2 ** compiled.netlist.nIn : 0;
  const errors = compiled.ok
    ? []
    : compiled.issues.filter((issue) => issue.severity === "error");

  return (
    <Panel
      title="Compiled for X Layer"
      description="Your board as the netlist bytes a TapeOut processor stores, compiled in this browser."
      bodyClassName="space-y-4"
    >
      {compiled.ok ? (
        <>
          {check?.equivalent ? (
            <div className="space-y-1">
              <p className="flex items-center gap-1.5 font-medium text-pass-ink">
                <IconPass className="shrink-0" />
                Matches your board on all {rows} rows
              </p>
              <p className="text-meta text-graphite">
                GateQuest's own TAP-02 evaluator ran the compiled bytes on every
                row in this browser and got the same outputs as your board.
              </p>
            </div>
          ) : null}
          <p className="text-meta text-graphite">
            {contents(compiled)}
            {compiled.bufferedOutputs > 0
              ? ` ${count(compiled.bufferedOutputs, "NOT-NOT pair was", "NOT-NOT pairs were")} added so the outputs come last, as the processor requires.`
              : null}
          </p>
          <dl className="space-y-2.5 text-meta">
            <div>
              <dt className="text-graphite">Netlist bytes</dt>
              <dd>
                <HexValue
                  value={compiled.bytes}
                  label="compiled netlist bytes"
                  head={12}
                  tail={8}
                  size="sm"
                />
              </dd>
            </div>
            <div>
              <dt className="text-graphite">Digest (keccak256)</dt>
              <dd>
                <HexValue
                  value={compiled.digest}
                  label="netlist digest"
                  head={8}
                  tail={6}
                  size="sm"
                />
              </dd>
            </div>
          </dl>
          {check?.equivalent ? null : check && check.unresolved.length > 0 ? (
            <Notice
              tone="caution"
              title="Some modules could not be checked here"
            >
              {count(check.unresolved.length, "module", "modules")} on the board
              {check.unresolved.length === 1 ? " is" : " are"} not in the pinned
              registry, so the compiled bytes were not checked against your
              board.
            </Notice>
          ) : check ? (
            <Notice
              tone="fault"
              title="The compiled netlist does not match your board"
            >
              It differs on{" "}
              {joinWords(
                check.mismatchedRows.map((index) =>
                  packBits(indexToBits(index, compiled.netlist.nIn)),
                ),
              )}
              . That means a bug in GateQuest's compiler, so nothing should be
              published from it.
            </Notice>
          ) : null}
        </>
      ) : (
        <div className="space-y-2">
          <p className="text-ink">
            Not compiled yet. A netlist needs every gate input in the output's
            path wired and no loops.
          </p>
          <ul className="list-disc space-y-1 pl-5 text-meta text-graphite">
            {errors.slice(0, ISSUES_SHOWN).map((issue) => (
              <li key={`${issue.code}:${issue.message}`}>{issue.message}</li>
            ))}
          </ul>
          {errors.length > ISSUES_SHOWN ? (
            <p className="text-meta text-graphite">
              {count(
                errors.length - ISSUES_SHOWN,
                "more problem",
                "more problems",
              )}{" "}
              on the board.
            </p>
          ) : null}
        </div>
      )}
      {publishing && compiled.ok && check?.equivalent ? (
        publishing(compiled)
      ) : (
        <p className="text-meta text-graphite">
          {unavailable ?? `This ${noun} runs only in your browser.`}
        </p>
      )}
      {children}
    </Panel>
  );
}
