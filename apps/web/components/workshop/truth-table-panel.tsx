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

/**
 * Where the packed byte gets a column of its own: once the table is wide enough for it beside the
 * input pills, which takes more room the more inputs there are. Below that the byte sits under the
 * pills in every row alike. Written out in full so Tailwind sees each class.
 */
const BYTE_COLUMN = {
  few: {
    cell: "hidden @min-[14.25rem]:table-cell",
    inline: "@min-[14.25rem]:hidden",
  },
  three: {
    cell: "hidden @min-[15.75rem]:table-cell",
    inline: "@min-[15.75rem]:hidden",
  },
  many: {
    cell: "hidden @min-[17.25rem]:table-cell",
    inline: "@min-[17.25rem]:hidden",
  },
} as const;

function byteColumn(inputCount: number): { cell: string; inline: string } {
  if (inputCount <= 2) return BYTE_COLUMN.few;
  return inputCount === 3 ? BYTE_COLUMN.three : BYTE_COLUMN.many;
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
  const byte = byteColumn(inputs.length);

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
              <th
                scope="col"
                className={cx("py-1.5 pr-2 font-medium", byte.cell)}
              >
                Byte
              </th>
              <th scope="col" className="py-1.5 pr-1 font-medium">
                Your draft
              </th>
              {expected ? (
                <th scope="col" className="py-1.5 font-medium">
                  Expected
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
                      className="inline-flex cursor-pointer flex-col items-start gap-0.5 rounded-chip p-0.5 text-left hover:bg-tray-strong max-sm:min-h-11"
                    >
                      <Pills values={row.inputs} ports={inputs} />
                      {/* In a narrow column the byte sits under the pills in every row alike. Ink, not
                          graphite: the hover fill would take graphite under 4.5:1. */}
                      <span
                        className={cx(
                          "font-mono text-meta-sm text-ink",
                          byte.inline,
                        )}
                      >
                        {packBits(row.inputs)}
                      </span>
                    </button>
                  </td>
                  {/* Where there is room the byte has its own column, so a row stays one line. */}
                  <td className={cx(cell, "pr-2", byte.cell)}>
                    <span className="whitespace-nowrap font-mono text-meta-sm text-ink">
                      {packBits(row.inputs)}
                    </span>
                  </td>
                  <td className={cell}>
                    <span className="inline-flex items-center gap-1.5">
                      <Pills values={row.outputs} ports={outputs} />
                      {/* The verdict's place is kept from the start, so a run never reflows the table. */}
                      {expected ? (
                        <span className="inline-flex w-3.5 shrink-0 justify-center">
                          {verdict ? (
                            <span title={verdict.words} className="inline-flex">
                              <verdict.Icon
                                size={14}
                                className={cx("shrink-0", verdict.tone)}
                              />
                              <span className="sr-only">
                                {verdict.words}
                                {first ? ", first failing case" : ""}
                              </span>
                            </span>
                          ) : null}
                        </span>
                      ) : null}
                    </span>
                  </td>
                  {expected ? (
                    <td className={cx(cell, "pr-0")}>
                      <Pills
                        values={expected[row.index] ?? []}
                        ports={outputs}
                      />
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
