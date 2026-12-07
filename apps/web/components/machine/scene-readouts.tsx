"use client";

import type { Signal } from "@gatequest/logic";
import type { ReactElement, ReactNode } from "react";
import { cx } from "@/components/ui/class-names";
import { SourceLabel } from "@/components/ui/source-label";
import { ValuePill } from "@/components/ui/value-pill";
import {
  type ChainRead,
  currentChainRead,
  isMismatch,
  type MachineState,
  packedInputs,
} from "@/lib/machine-state";
import { failoverNote, rpcHost } from "@/lib/rpc-host";
import {
  formatBlock,
  formatElapsed,
  formatLatency,
  sentenceCase,
} from "./format";
import type { BayContents } from "./types";
import { type ClockReading, elapsedSince, useClock } from "./use-clock";

type Tone = "plain" | "idle" | "pending" | "caution" | "fault";

const CELL_TONE: Record<Tone, string> = {
  plain: "border-rule",
  idle: "border-dashed border-rule",
  pending: "border-dashed border-caution",
  caution: "border-caution",
  fault: "border-fault bg-fault/7",
};

type LampTone = "off" | "hi" | "caution" | "fault" | "idle";

function Lamp({ tone }: { tone: LampTone }): ReactElement {
  return (
    <span
      aria-hidden="true"
      className={cx(
        "mt-1 size-3.5 shrink-0 rounded-full border-[1.5px]",
        tone === "idle" ? "border-dashed border-graphite" : "border-ink",
        tone === "hi" && "bg-signal-hi",
        tone === "caution" && "bg-caution",
        tone === "fault" && "bg-fault",
        (tone === "off" || tone === "idle") && "bg-paper",
      )}
    />
  );
}

function lampFor(value: Signal | undefined): LampTone {
  if (value === undefined || value === null) return "caution";
  return value === 1 ? "hi" : "off";
}

/** Output values in pin order. Position is the identity of each bit: imported labels can repeat. */
function Values({
  values,
  labels,
}: {
  values: readonly Signal[];
  labels: readonly string[];
}): ReactElement {
  return (
    <span className="inline-flex gap-1">
      {values.map((value, position) => {
        const label = labels[position] ?? `Output ${position + 1}`;
        return (
          <ValuePill
            key={`${position}:${label}`}
            value={value}
            label={label}
            size="sm"
          />
        );
      })}
    </span>
  );
}

function Mono({ children }: { children: ReactNode }): ReactElement {
  return <span className="font-mono text-ink">{children}</span>;
}

interface CellProps {
  label: string;
  tone: Tone;
  lamp: LampTone;
  children: ReactNode;
}

function Cell({ label, tone, lamp, children }: CellProps): ReactElement {
  return (
    <section
      aria-label={label}
      className={cx(
        "flex min-w-0 gap-2.5 rounded-control border bg-paper px-3 py-2.5",
        CELL_TONE[tone],
      )}
    >
      <Lamp tone={lamp} />
      <div className="min-w-0 flex-1 space-y-1 text-meta-sm text-graphite">
        {children}
      </div>
    </section>
  );
}

function LocalReadout({
  state,
  mismatch,
  emptyBay,
}: {
  state: MachineState;
  mismatch: boolean;
  /** Nothing is in the logic bay, so the readout says how to fill it. */
  emptyBay: boolean;
}): ReactElement {
  const outputs = state.local.outputs;
  const floating = outputs.some((value) => value === null);
  const tone: Tone = mismatch ? "fault" : floating ? "caution" : "plain";

  return (
    <Cell
      label="Local result"
      tone={tone}
      lamp={mismatch ? "fault" : lampFor(outputs[0])}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <SourceLabel source={state.local.source} size="sm" />
        <Values
          values={outputs}
          labels={state.outputs.map((port) => port.label)}
        />
      </div>
      {mismatch ? (
        <p className="text-fault-ink">Disagrees with X Layer</p>
      ) : emptyBay ? (
        <p className="text-caution-ink">
          Nothing in the logic bay. Install a module from the tray.
        </p>
      ) : floating ? (
        <p className="text-caution-ink">No signal on the output</p>
      ) : (
        <p>Computed in this browser</p>
      )}
    </Cell>
  );
}

interface ChainReadoutProps {
  state: MachineState;
  chain: NonNullable<MachineState["chain"]>;
  read: ChainRead;
  mismatch: boolean;
  comparable: boolean;
  clock: ClockReading | null;
}

/**
 * A chain source label appears only once the read has returned. Until then the cell
 * says what is being asked and shows the pending or unavailable label instead.
 */
function ChainReadout({
  state,
  chain,
  read,
  mismatch,
  comparable,
  clock,
}: ChainReadoutProps): ReactElement {
  // Wraps rather than truncates, so the processor's name is never cut off.
  const heading = (
    <p className="text-meta font-medium text-ink wrap-anywhere">
      X Layer{" "}
      <span className="font-normal text-graphite">{chain.target.label}</span>
    </p>
  );
  const inputs = (
    <>
      Inputs <Mono>{packedInputs(state)}</Mono>
    </>
  );

  if (read.status === "pending") {
    return (
      <Cell label="X Layer result" tone="pending" lamp="caution">
        {heading}
        <div className="flex flex-wrap items-center gap-1.5">
          <SourceLabel source="pending" size="sm" />
          {clock ? (
            <span className="font-mono text-caution-ink tabular-nums">
              {formatElapsed(elapsedSince(read.startedAt, clock))}
            </span>
          ) : null}
        </div>
        <p>{inputs}</p>
      </Cell>
    );
  }

  if (read.status === "done") {
    const { evaluation } = read;
    const failover = failoverNote(evaluation.rpcUrl);
    return (
      <Cell
        label="X Layer result"
        tone={mismatch ? "fault" : "plain"}
        lamp={mismatch ? "fault" : lampFor(evaluation.outputs[0])}
      >
        {heading}
        <div className="flex flex-wrap items-center gap-1.5">
          <SourceLabel source={chain.source} size="sm" />
          <span className="inline-flex items-center gap-1.5">
            returned
            <Values
              values={evaluation.outputs}
              labels={state.outputs.map((port) => port.label)}
            />
          </span>
        </div>
        <p>
          At block <Mono>{formatBlock(evaluation.blockNumber)}</Mono>
        </p>
        <p>
          {inputs}
          {read.elapsedMs === undefined ? null : (
            <>
              , answered in <Mono>{formatLatency(read.elapsedMs)}</Mono>
            </>
          )}
        </p>
        <p className="wrap-anywhere">
          Answered by <Mono>{rpcHost(evaluation.rpcUrl)}</Mono>
          {failover ? ` ${failover}` : null}, eth_call{" "}
          <Mono>{formatLatency(evaluation.latencyMs)}</Mono>
        </p>
        {comparable ? (
          <p className={mismatch ? "text-fault-ink" : "text-pass-ink"}>
            {mismatch ? "Disagrees with local result" : "Matches local result"}
          </p>
        ) : null}
      </Cell>
    );
  }

  if (read.status === "error") {
    return (
      <Cell label="X Layer result" tone="fault" lamp="fault">
        {heading}
        <div>
          <SourceLabel source="unavailable" size="sm" />
        </div>
        <p className="text-fault-ink">{sentenceCase(read.message)}</p>
        <p>{inputs}</p>
      </Cell>
    );
  }

  return (
    <Cell label="X Layer result" tone="idle" lamp="idle">
      {heading}
      <p>Not checked for these inputs</p>
      <p>{inputs}</p>
    </Cell>
  );
}

interface SceneReadoutsProps {
  state: MachineState;
  bay: BayContents;
  className?: string;
}

/**
 * The local lamp and, when chain data exists, a separate X Layer readout. A chain value
 * is shown only for the inputs on screen (currentChainRead) and never looks final while
 * the read is pending. On a mismatch both turn to fault and say so.
 */
export function SceneReadouts({
  state,
  bay,
  className,
}: SceneReadoutsProps): ReactElement {
  const read = currentChainRead(state);
  const mismatch = isMismatch(state);
  const clock = useClock(read.status === "pending");
  const comparable =
    read.status === "done" &&
    state.local.outputs.every((value) => value !== null);
  const relation = comparable ? (mismatch ? "≠" : "=") : null;

  if (state.chain === null) {
    return (
      <div className={cx("border-t border-rule p-3", className)}>
        <LocalReadout
          state={state}
          mismatch={false}
          emptyBay={bay.kind === "empty"}
        />
      </div>
    );
  }

  return (
    <div
      className={cx(
        "grid gap-2 border-t border-rule p-3 @min-[34rem]:grid-cols-[minmax(0,1fr)_1.5rem_minmax(0,1fr)]",
        className,
      )}
    >
      <LocalReadout
        state={state}
        mismatch={mismatch}
        emptyBay={bay.kind === "empty"}
      />
      <span
        aria-hidden="true"
        className={cx(
          "items-center justify-center text-h3 leading-none",
          relation ? "flex" : "hidden @min-[34rem]:flex",
          mismatch ? "text-fault-ink" : "text-pass-ink",
        )}
      >
        {relation}
      </span>
      <ChainReadout
        state={state}
        chain={state.chain}
        read={read}
        mismatch={mismatch}
        comparable={comparable}
        clock={clock}
      />
    </div>
  );
}

/** The bits of a read's outputs as the strip writes them: "0", or "1, 0" for two outputs. */
function bitsText(bits: readonly Signal[]): string {
  return bits.map((bit) => (bit === null ? "?" : String(bit))).join(", ");
}

/**
 * One line under a scene: the label of the result that drives the machine and, for an X Layer
 * answer, the block it ran at. A chain label appears only once X Layer answered for the inputs
 * on screen; until then the line says the local preview drives the machine.
 */
export function CompactReadout({
  state,
  className,
}: {
  state: MachineState;
  className?: string;
}): ReactElement {
  const read = currentChainRead(state);
  const line = compactLine(state, read);
  return (
    <div
      className={cx(
        "flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 border-t border-rule px-3 py-2",
        className,
      )}
    >
      <SourceLabel source={line.source} size="sm" />
      <span
        className={cx(
          "text-meta",
          line.fault ? "text-fault-ink" : "text-graphite",
        )}
      >
        {line.text}
      </span>
    </div>
  );
}

function compactLine(
  state: MachineState,
  read: ChainRead,
): {
  source: Parameters<typeof SourceLabel>[0]["source"];
  text: ReactNode;
  fault: boolean;
} {
  const local = state.local.source;
  if (state.chain === null) {
    return { source: local, text: "Computed in this browser", fault: false };
  }
  switch (read.status) {
    case "done":
      if (isMismatch(state)) {
        return {
          source: state.chain.source,
          text: "X Layer and the module's table disagree, so the machine stops.",
          fault: true,
        };
      }
      return {
        source: state.chain.source,
        text: (
          <>
            returned{" "}
            <span className="font-mono text-ink">
              {bitsText(read.evaluation.outputs)}
            </span>{" "}
            at block{" "}
            <span className="font-mono text-ink">
              {formatBlock(read.evaluation.blockNumber)}
            </span>
          </>
        ),
        fault: false,
      };
    case "pending":
      return {
        source: "pending",
        text: "The local preview drives the gate until X Layer answers.",
        fault: false,
      };
    case "error":
      return { source: "unavailable", text: read.message, fault: false };
    default:
      return { source: local, text: "Computed in this browser", fault: false };
  }
}
