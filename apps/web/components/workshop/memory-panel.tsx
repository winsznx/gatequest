"use client";

import type { StepReference } from "@gatequest/content";
import {
  type Circuit,
  compileSequential,
  type SequentialRow,
  type Signal,
  verifySequential,
} from "@gatequest/logic";
import { type Bit, X_LAYER } from "@gatequest/tapeout";
import { type ReactElement, useRef } from "react";
import {
  formatBlock,
  formatLatency,
  sentenceCase,
} from "@/components/machine/format";
import { Button } from "@/components/ui/button";
import { cx } from "@/components/ui/class-names";
import { HexValue } from "@/components/ui/hex-value";
import { IconCaution, IconFault, IconPass } from "@/components/ui/icons";
import { Notice } from "@/components/ui/notice";
import { Panel } from "@/components/ui/panel";
import { SourceLabel } from "@/components/ui/source-label";
import { ValuePill } from "@/components/ui/value-pill";
import type { MachinePort } from "@/lib/machine-state";
import type { ChainSteps } from "@/lib/use-chain-read";

/** The board's stored bits, packed after its other inputs. */
export const MEMORY_LAYOUT = { stateBits: 1 } as const;

type Verdict = "match" | "differs" | "no-signal";

const VERDICTS: Record<
  Verdict,
  { words: string; tone: string; Icon: typeof IconPass }
> = {
  match: { words: "Match", tone: "text-pass-ink", Icon: IconPass },
  differs: { words: "Differs", tone: "text-fault-ink", Icon: IconFault },
  "no-signal": {
    words: "No signal",
    tone: "text-caution-ink",
    Icon: IconCaution,
  },
};

/** Every (state, inputs) row of the reference, in the order sequentialRows numbers them. */
export function stepRows(
  reference: StepReference,
): { state: Bit[]; inputs: Bit[] }[] {
  return Array.from(
    { length: 2 ** (reference.nIn + reference.nState) },
    (_, index) => ({
      state: bitsOf(index % 2 ** reference.nState, reference.nState),
      inputs: bitsOf(Math.floor(index / 2 ** reference.nState), reference.nIn),
    }),
  );
}

function bitsOf(value: number, width: number): Bit[] {
  return Array.from({ length: width }, (_, i) => ((value >> i) & 1) as Bit);
}

function verdictOf(local: readonly Signal[], chain: readonly Bit[]): Verdict {
  if (local.some((bit) => bit === null)) return "no-signal";
  return local.every((bit, i) => bit === chain[i]) ? "match" : "differs";
}

interface MemoryPanelProps {
  circuit: Circuit;
  reference: StepReference;
  steps: ChainSteps;
  /** The board's next-state rows when the comparison was asked for; null before. */
  compared: SequentialRow[] | null;
  /** The board changed after the comparison was asked for. */
  outdated: boolean;
  /** Machine inputs: the board's inputs, then the stored bits. */
  ports: readonly MachinePort[];
  onCompare: () => void;
  onCancel: () => void;
}

/**
 * The memory mission's X Layer tab. It shows the board compiled into a TapeOut circuit with a
 * LATCH, checked beat by beat in this browser, and compares the board with a published LATCH
 * circuit through `step`: a read that takes the stored bit as an argument and returns the next
 * one. Nothing is stored on chain; the beacon's memory lives in this browser.
 */
export function MemoryPanel({
  circuit,
  reference,
  steps,
  compared,
  outdated,
  ports,
  onCompare,
  onCancel,
}: MemoryPanelProps): ReactElement {
  const compareButton = useRef<HTMLButtonElement>(null);
  const compiled = compileSequential(circuit, MEMORY_LAYOUT);
  const verified = compiled.ok
    ? verifySequential(circuit, compiled, MEMORY_LAYOUT)
    : null;
  const nIn = reference.nIn;
  const inputPorts = ports.slice(0, nIn);
  const statePort = ports[nIn];
  const done = steps.status === "done" && compared !== null;
  const rows = done
    ? steps.rows.map((chain, index) => {
        const local = compared[index]?.next ?? [null];
        return {
          chain,
          local,
          verdict: verdictOf(local, chain.newState),
          stored: chain.outputs,
        };
      })
    : [];
  const differs = rows.filter((row) => row.verdict !== "match").length;
  const first = done ? steps.rows[0] : undefined;
  const label = `circuit #${reference.circuitId} on ${reference.cpuName} (CPU #${reference.cpuIndex})`;

  function cancel(): void {
    onCancel();
    compareButton.current?.focus();
  }

  return (
    <div className="space-y-4">
      <Panel
        title="Your board as a circuit with memory"
        description="TapeOut keeps memory in LATCH records: a LATCH outputs the bit it stored at the last beat and stores a new one at the end of this beat."
        bodyClassName="space-y-3"
      >
        {compiled.ok && verified ? (
          <>
            <p className="text-meta text-graphite">
              GateQuest closes your board's loop with one LATCH: Next beat goes
              into it, and its output is Beacon now. The circuit has{" "}
              {compiled.netlist.nIn} inputs, {compiled.nState} stored bit and{" "}
              {compiled.netlist.elements.length} records.
            </p>
            {verified.equivalent ? (
              <Notice tone="pass" title="Every beat matches your board.">
                All {2 ** (compiled.netlist.nIn + compiled.nState)} cases of
                (Beacon now, inputs) were run through the compiled bytes in this
                browser.
              </Notice>
            ) : (
              <Notice tone="caution" title="Your board is not finished yet.">
                The compiled circuit and your board disagree on{" "}
                {verified.mismatchedRows.length} cases, usually because Next
                beat has no signal in some of them.
              </Notice>
            )}
            <HexValue
              value={compiled.bytes}
              label="LATCH circuit netlist"
              head={14}
              tail={8}
              size="sm"
            />
          </>
        ) : (
          <p className="text-meta text-graphite">
            Wire Next beat from NAND gates and the board compiles into a circuit
            with a LATCH here.
          </p>
        )}
      </Panel>

      <Panel
        title="X Layer reference"
        description={`Compare your board with ${label}, a LATCH circuit already published on X Layer.`}
        bodyClassName="space-y-4"
      >
        <dl className="grid gap-1 text-meta">
          <div className="flex flex-wrap gap-x-2">
            <dt className="text-graphite">Processor</dt>
            <dd>
              <a
                href={X_LAYER.explorer.addressUrl(reference.cpu)}
                target="_blank"
                rel="noreferrer"
                className="font-mono text-signal-hi-ink underline decoration-signal-hi-ink/40 underline-offset-2 hover:decoration-current"
              >
                {reference.cpu.slice(0, 8)}…{reference.cpu.slice(-6)}
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            </dd>
          </div>
          <div className="flex flex-wrap gap-x-2">
            <dt className="text-graphite">Owner</dt>
            <dd className="font-mono text-ink">
              {reference.owner.slice(0, 8)}…{reference.owner.slice(-6)}
            </dd>
          </div>
        </dl>
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              ref={compareButton}
              variant={
                steps.status === "idle" || outdated ? "primary" : "secondary"
              }
              loading={steps.status === "pending"}
              loadingLabel="Stepping on X Layer"
              onClick={onCompare}
            >
              {steps.status === "idle"
                ? "Compare with X Layer reference"
                : "Compare again"}
            </Button>
            {steps.status === "pending" ? (
              <Button variant="quiet" onClick={cancel}>
                Cancel
              </Button>
            ) : null}
          </div>
          {steps.status === "idle" ? (
            <p className="text-meta text-graphite">
              One read calls <code className="font-mono">step</code> on every
              combination of Beacon now and the inputs at a single block. step
              is a read: the stored bit goes in with each call and the next one
              comes back. Nothing is written to X Layer.
            </p>
          ) : null}
        </div>

        {steps.status === "error" ? (
          <Notice tone="fault" live title="The X Layer comparison failed.">
            {sentenceCase(steps.message)}
          </Notice>
        ) : null}

        {done && first ? (
          <div className="space-y-3">
            {outdated ? (
              <Notice
                tone="caution"
                live
                title="This comparison is out of date."
              >
                You changed your board after it ran. Compare again to check the
                board as it is now.
              </Notice>
            ) : null}
            <div className="flex flex-wrap gap-1.5">
              <SourceLabel source="LOCAL_DRAFT" size="sm" />
              <SourceLabel source="CHAIN_REFERENCE" size="sm" />
            </div>
            <div className="-mx-1 overflow-x-auto px-1">
              <table className="w-full border-separate border-spacing-0 text-meta">
                <caption className="sr-only">
                  Your board's next beat beside the reference's step for every
                  case
                </caption>
                <thead>
                  <tr className="text-left align-bottom text-meta-sm text-graphite">
                    <th scope="col" className="py-1.5 pr-1 font-medium">
                      Inputs, now
                    </th>
                    <th scope="col" className="py-1.5 pr-1 font-medium">
                      Your next
                    </th>
                    <th scope="col" className="py-1.5 pr-1 font-medium">
                      X Layer next
                    </th>
                    <th scope="col" className="py-1.5 font-medium">
                      Match
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const verdict = VERDICTS[row.verdict];
                    const cell =
                      "border-t border-rule py-1.5 pr-3 align-middle";
                    return (
                      <tr
                        key={`${row.chain.state.join("")}-${row.chain.inputs.join("")}`}
                      >
                        <td className={cell}>
                          <span className="inline-flex gap-1">
                            {row.chain.inputs.map((bit, i) => (
                              <ValuePill
                                // Inputs are identified by position; labels can repeat.
                                key={`${i}:${inputPorts[i]?.label ?? i}`}
                                value={bit}
                                label={inputPorts[i]?.label ?? `Input ${i}`}
                                size="sm"
                              />
                            ))}
                            <ValuePill
                              value={row.chain.state[0] ?? null}
                              label={statePort?.label ?? "Beacon now"}
                              size="sm"
                            />
                          </span>
                        </td>
                        <td className={cell}>
                          <ValuePill
                            value={row.local[0] ?? null}
                            label="Your next beat"
                            size="sm"
                          />
                        </td>
                        <td className={cell}>
                          <ValuePill
                            value={row.chain.newState[0] ?? null}
                            label="X Layer next beat"
                            size="sm"
                          />
                        </td>
                        <td className={cx(cell, "pr-0")}>
                          <span className="inline-flex items-center gap-1 whitespace-nowrap font-medium text-ink">
                            <verdict.Icon
                              size={14}
                              className={cx("shrink-0", verdict.tone)}
                            />
                            {verdict.words}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {outdated ? null : (
              <output className="block font-medium text-ink">
                {differs === 0
                  ? `Your board's next beat matches the reference's step on all ${rows.length} cases.`
                  : `Your board differs from the reference on ${differs} of ${rows.length} cases.`}
              </output>
            )}
            <dl className="space-y-2 text-meta">
              <div>
                <dt className="text-graphite">Stepped at block</dt>
                <dd>
                  <a
                    href={X_LAYER.explorer.blockUrl(first.blockNumber)}
                    target="_blank"
                    rel="noreferrer"
                    className="font-mono text-signal-hi-ink underline decoration-signal-hi-ink/40 underline-offset-2 hover:decoration-current"
                  >
                    {formatBlock(first.blockNumber)}
                    <span className="sr-only"> (opens in a new tab)</span>
                  </a>
                </dd>
              </div>
              <div>
                <dt className="text-graphite">Answered in</dt>
                <dd className="text-ink">
                  <span className="font-mono">
                    {formatLatency(steps.elapsedMs)}
                  </span>{" "}
                  from the moment you asked, by {new URL(first.rpcUrl).host}
                </dd>
              </div>
              <div>
                <dt className="text-graphite">Calldata for the first case</dt>
                <dd>
                  <HexValue
                    value={first.calldata}
                    label="step calldata"
                    head={10}
                    tail={6}
                    size="sm"
                  />
                </dd>
              </div>
            </dl>
          </div>
        ) : null}
      </Panel>
    </div>
  );
}
