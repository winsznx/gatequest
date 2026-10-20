"use client";

import type {
  MissionCheck,
  MissionRowResult,
  TruthTableRow,
} from "@gatequest/logic";
import { type Bit, packBits } from "@gatequest/tapeout";
import type { ReactElement, ReactNode } from "react";
import { cx } from "@/components/ui/class-names";
import { IconCaution, IconFault, IconPass } from "@/components/ui/icons";
import { Panel } from "@/components/ui/panel";
import { ValuePill } from "@/components/ui/value-pill";
import { sameBits } from "@/lib/bits";
import { joinWords } from "@/lib/hints";
import type { MachinePort } from "@/lib/machine-state";

type Verdict = "pass" | "fail" | "no-signal";

function verdictOf(row: MissionRowResult): Verdict {
  if (row.pass) return "pass";
  return row.outputs.some((value) => value === null) ? "no-signal" : "fail";
}

const VERDICTS: Record<
  Verdict,
  { words: string; tone: string; Icon: typeof IconPass }
> = {
  pass: { words: "Passes", tone: "text-pass-ink", Icon: IconPass },
  fail: { words: "Fails", tone: "text-fault-ink", Icon: IconFault },
  "no-signal": {
    words: "No signal",
    tone: "text-caution-ink",
    Icon: IconCaution,
  },
};

function caseWords(
  ports: readonly MachinePort[],
  bits: readonly Bit[],
): string {
  return ports.map((port, i) => `${port.label}=${bits[i] ?? 0}`).join(", ");
}

function Pills({
  values,
  ports,
}: {
  values: readonly (Bit | null)[];
  ports: readonly MachinePort[];
}): ReactElement {
  return (
    <span className="inline-flex gap-1">
      {ports.map((port, i) => (
        <ValuePill
          // Imported port names can repeat, so a pill is identified by its position.
          key={`${i}:${port.name}`}
          value={values[i] ?? null}
          label={port.label}
          size="sm"
        />
      ))}
    </span>
  );
}

interface TruthTablePanelProps {
  inputs: readonly MachinePort[];
  outputs: readonly MachinePort[];
  /** truthTable(circuit) of the board as it is now. */
  rows: readonly TruthTableRow[];
  /** The mission's outputs per packed input; null in free play. */
  expected: readonly (readonly Bit[])[] | null;
  /** The last run, only while the board is unchanged since it ran. */
  check: MissionCheck | null;
  /** The machine's switches, so the row it is showing stands out. */
  bits: readonly Bit[];
  onSetInputs: (bits: Bit[]) => void;
  /** Run controls and their result, for missions. */
  children?: ReactNode;
}

/**
 * The circuit's whole truth table, recomputed on every edit, beside the mission's expected
 * outputs. After a run, each row says whether it passes and the first failing row stands
 * out. Pressing a row's inputs sets the machine's switches to that case.
 */
export function TruthTablePanel({
  inputs,
  outputs,
  rows,
  expected,
  check,
  bits,
  onSetInputs,
  children,
}: TruthTablePanelProps): ReactElement {
  const firstFailing = check?.firstFailingIndex ?? null;
  const firstInput = inputs[0]?.label;

  return (
    <Panel
      title="Truth table"
      description={
        expected
          ? "Every case of your circuit, worked out in this browser, beside what the mission expects."
          : "Every case of your circuit, worked out in this browser."
      }
      bodyClassName="space-y-4"
    >
      <p className="text-meta-sm text-graphite">
        Inputs in order: {joinWords(inputs.map((port) => port.label))}, then the
        byte X Layer would receive
        {firstInput ? `, with ${firstInput} in bit 0` : ""}.
        {outputs.length > 1
          ? ` Outputs in order: ${joinWords(outputs.map((port) => port.label))}.`
          : null}{" "}
        Press a case to try it on the machine.
      </p>
      <div className="@container -mx-1 overflow-x-auto px-1">
        <table className="w-full border-separate border-spacing-0 text-meta">
          <caption className="sr-only">
            {expected
              ? "Your circuit's outputs for every input case, with the expected outputs"
              : "Your circuit's outputs for every input case"}
          </caption>
          <thead>
            <tr className="text-left text-meta-sm text-graphite">
              <th scope="col" className="py-1.5 pr-1 font-medium">
                Inputs
              </th>
              <th scope="col" className="py-1.5 pr-1 font-medium">
                Your draft
              </th>
              {expected ? (
                <th scope="col" className="py-1.5 pr-1 font-medium">
                  Expected
                </th>
              ) : null}
              {check ? (
                <th scope="col" className="py-1.5 font-medium">
                  Check
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const onMachine = sameBits(row.inputs, bits);
              const result = check?.rows.find(
                (candidate) => candidate.index === row.index,
              );
              const verdict = result ? VERDICTS[verdictOf(result)] : null;
              const first = firstFailing === row.index;
              const cell = cx(
                "border-t border-rule py-1.5 pr-1 align-middle",
                first && "bg-fault/8",
                onMachine && !first && "bg-tray",
              );
              return (
                <tr
                  key={row.index}
                  aria-current={onMachine ? "true" : undefined}
                >
                  <td
                    className={cx(
                      cell,
                      "border-l-2 pl-1.5",
                      first
                        ? "border-l-fault"
                        : onMachine
                          ? "border-l-signal-hi-ink"
                          : "border-l-transparent",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => onSetInputs([...row.inputs])}
                      aria-label={`Set the machine to ${caseWords(inputs, row.inputs)}, packed ${packBits(row.inputs)}${onMachine ? ", showing now" : ""}`}
                      className="inline-flex cursor-pointer flex-wrap items-center gap-x-1.5 gap-y-0.5 rounded-chip p-0.5 text-left hover:bg-tray-strong max-sm:min-h-11"
                    >
                      <Pills values={row.inputs} ports={inputs} />
                      {/* Ink, not graphite: the hover fill would take graphite under 4.5:1. */}
                      <span className="font-mono text-meta-sm text-ink">
                        {packBits(row.inputs)}
                      </span>
                    </button>
                  </td>
                  <td className={cell}>
                    <Pills values={row.outputs} ports={outputs} />
                  </td>
                  {expected ? (
                    <td className={cell}>
                      <Pills
                        values={expected[row.index] ?? []}
                        ports={outputs}
                      />
                    </td>
                  ) : null}
                  {check ? (
                    <td className={cx(cell, "pr-0")}>
                      {verdict ? (
                        <span
                          title={verdict.words}
                          className="inline-flex items-center gap-1 whitespace-nowrap font-medium text-ink"
                        >
                          {/* The icon carries the tone; the words stay ink so they read on the highlighted row's tray fill. */}
                          <verdict.Icon
                            size={14}
                            className={cx("shrink-0", verdict.tone)}
                          />
                          {/* In the narrow inspector column the icon's shape carries the verdict. */}
                          <span className="sr-only @min-[18rem]:not-sr-only">
                            {verdict.words}
                          </span>
                          {first ? (
                            <span className="sr-only">
                              , first failing case
                            </span>
                          ) : null}
                        </span>
                      ) : null}
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {children}
    </Panel>
  );
}
