"use client";

import { resolveCuratedCircuit } from "@gatequest/content";
import { type Circuit, compile, verifyCompiled } from "@gatequest/logic";
import { indexToBits, packBits } from "@gatequest/tapeout";
import type { ReactElement, ReactNode } from "react";
import { HexValue } from "@/components/ui/hex-value";
import { Notice } from "@/components/ui/notice";
import { Panel } from "@/components/ui/panel";
import { joinWords } from "@/lib/hints";

const ISSUES_SHOWN = 3;

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

interface CompiledPanelProps {
  circuit: Circuit;
  /** What the panel's closing statement calls the board: "composition", "circuit". */
  noun: string;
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
          <p className="text-ink">
            {count(compiled.refCount, "REF record", "REF records")} and{" "}
            {count(compiled.nandCount, "NAND gate", "NAND gates")},{" "}
            {count((compiled.bytes.length - 2) / 2, "byte", "bytes")}.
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
          {check?.equivalent ? (
            <Notice
              tone="pass"
              title={`Compiled netlist matches your board on all ${rows} rows (checked in your browser with GateQuest's TAP-02 evaluator).`}
            />
          ) : check && check.unresolved.length > 0 ? (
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
      <p className="text-meta text-graphite">
        This {noun} runs only in your browser. Publishing it to X Layer needs a
        wallet and comes next.
      </p>
      {children}
    </Panel>
  );
}
