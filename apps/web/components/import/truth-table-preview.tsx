"use client";

import type { ImportedPort, ImportReport } from "@gatequest/circuitverse";
import type { Signal } from "@gatequest/logic";
import type { ChainEvaluation } from "@gatequest/tapeout";
import type { ReactElement } from "react";
import { cx } from "@/components/ui/class-names";
import { ValuePill } from "@/components/ui/value-pill";
import { sameBits } from "@/lib/bits";
import { packedRow } from "./bits";
import { elementName } from "./import-text";

export interface ChainColumn {
  /** What was evaluated, such as "XOR circuit #1 on OnlyTestXLayer". */
  label: string;
  rows: readonly ChainEvaluation[];
}

interface TruthTablePreviewProps {
  report: ImportReport;
  /** Packed index of the row the signal board shows now. */
  currentRow: number;
  /** X Layer results for every row, once a comparison has returned. */
  chain: ChainColumn | null;
}

function portName(port: ImportedPort, kind: "Input" | "Output"): string {
  return elementName(kind, port.cvElementIndex, port.label);
}

const HEAD = "px-2 py-1.5 font-medium whitespace-nowrap";
/** Group titles span the output columns and may wrap, so a phone keeps every column in view. */
const GROUP_HEAD = "px-2 py-1.5 font-medium";
const CELL = "px-2 py-1.5";
const GROUP_EDGE = "border-l border-rule";

function OutputCells({
  values,
  reference,
  labels,
  ids,
}: {
  values: readonly Signal[];
  /** The NAND circuit's outputs; a differing value is marked. */
  reference: readonly Signal[];
  labels: readonly string[];
  /** Output node ids, one per value: the bit position is the identity. */
  ids: readonly string[];
}): ReactElement {
  return (
    <>
      {values.map((value, i) => {
        const differs = value !== reference[i];
        return (
          <td
            key={ids[i] ?? `output-${i}`}
            className={cx(CELL, i === 0 && GROUP_EDGE, differs && "bg-fault/7")}
          >
            <span className="inline-flex items-center gap-1.5">
              <ValuePill size="sm" value={value} label={labels[i]} />
              {differs ? (
                <span className="text-meta-sm text-fault-ink">differs</span>
              ) : null}
            </span>
          </td>
        );
      })}
    </>
  );
}

/**
 * Every input row of the imported circuit: the CircuitVerse gate-level result, the NAND
 * circuit's result and, after a comparison, what X Layer returned. Inputs are LSB-first,
 * so the row index is the packed input byte.
 */
export function TruthTablePreview({
  report,
  currentRow,
  chain,
}: TruthTablePreviewProps): ReactElement {
  const inputs = report.inputs.map((port) => portName(port, "Input"));
  const outputs = report.outputs.map((port) => portName(port, "Output"));
  const outputIds = report.outputs.map((port) => port.nodeId);
  const width = inputs.length;
  const groups: { key: string; title: string }[] = [
    { key: "cv", title: "CircuitVerse gates" },
    { key: "nand", title: "NAND circuit" },
    ...(chain ? [{ key: "chain", title: "X Layer" }] : []),
  ];

  // `relative` makes the scroller the containing block of the cells' screen-reader text,
  // which is absolutely positioned and would otherwise widen the page on a phone.
  return (
    <div className="relative -mx-4 overflow-x-auto px-4 md:-mx-5 md:px-5">
      <table className="w-full border-collapse text-left text-meta">
        <caption className="sr-only">
          Truth table of the imported circuit, one row per input combination
        </caption>
        <thead className="text-graphite">
          <tr>
            <th scope="colgroup" colSpan={width} className={HEAD}>
              Inputs
            </th>
            <th
              scope="col"
              rowSpan={2}
              className={cx(GROUP_HEAD, GROUP_EDGE, "align-bottom")}
            >
              Input byte
            </th>
            {groups.map((group) => (
              <th
                key={group.key}
                scope="colgroup"
                colSpan={outputs.length}
                className={cx(GROUP_HEAD, GROUP_EDGE, "align-bottom")}
              >
                {group.title}
              </th>
            ))}
          </tr>
          <tr className="border-b border-rule">
            {inputs.map((name, k) => (
              <th
                key={report.inputs[k]?.nodeId ?? k}
                scope="col"
                className={HEAD}
              >
                <span className="block max-w-32 truncate text-ink" title={name}>
                  {name}
                </span>
                <span className="block font-normal">bit {k}</span>
              </th>
            ))}
            {groups.map((group) =>
              outputs.map((name, j) => (
                <th
                  key={`${group.key}:${report.outputs[j]?.nodeId ?? j}`}
                  scope="col"
                  className={cx(HEAD, j === 0 && GROUP_EDGE)}
                >
                  <span
                    className="block max-w-32 truncate text-ink"
                    title={name}
                  >
                    {name}
                  </span>
                  <span className="block font-normal">bit {j}</span>
                </th>
              )),
            )}
          </tr>
        </thead>
        <tbody className="font-mono">
          {report.truthTable.map((row) => {
            const current = row.index === currentRow;
            const fromChain = chain?.rows.find((evaluation) =>
              sameBits(evaluation.inputs, row.inputs),
            );
            return (
              <tr
                key={row.index}
                className={cx(
                  "border-b border-rule last:border-b-0",
                  current && "bg-tray",
                )}
              >
                {row.inputs.map((bit, k) => (
                  <td key={report.inputs[k]?.nodeId ?? k} className={CELL}>
                    {bit}
                  </td>
                ))}
                <td className={cx(CELL, GROUP_EDGE, "text-ink")}>
                  {packedRow(row.index, width)}
                  {current ? (
                    // On a phone the highlighted row says it; the words stay for screen readers.
                    <span className="sr-only font-sans text-meta-sm text-graphite sm:not-sr-only sm:ml-2">
                      on the board
                    </span>
                  ) : null}
                </td>
                <OutputCells
                  values={row.circuitverse}
                  reference={row.lowered}
                  labels={outputs}
                  ids={outputIds}
                />
                <OutputCells
                  values={row.lowered}
                  reference={row.lowered}
                  labels={outputs}
                  ids={outputIds}
                />
                {chain ? (
                  fromChain ? (
                    <OutputCells
                      values={fromChain.outputs}
                      reference={row.lowered}
                      labels={outputs}
                      ids={outputIds}
                    />
                  ) : (
                    <td
                      colSpan={outputs.length}
                      className={cx(
                        CELL,
                        GROUP_EDGE,
                        "font-sans text-graphite",
                      )}
                    >
                      Not returned
                    </td>
                  )
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
