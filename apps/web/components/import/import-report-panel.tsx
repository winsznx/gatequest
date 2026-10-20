import type {
  ElementGroup,
  ImportedPort,
  ImportIssue,
  ImportReport,
} from "@gatequest/circuitverse";
import { type Circuit, nodeLabel } from "@gatequest/logic";
import type { ReactElement, ReactNode } from "react";
import { cx } from "@/components/ui/class-names";
import { IconFault, IconInfo } from "@/components/ui/icons";
import { Panel } from "@/components/ui/panel";
import { packedRow } from "./bits";
import { elementName, grouped, plural } from "./import-text";

/** Labels shown per element type before the rest are counted. */
const LABELS_SHOWN = 6;

const TABLE = "w-full border-collapse text-left text-meta";
const HEAD = "py-1.5 pr-3 font-medium text-graphite";
const CELL = "py-1.5 pr-3 align-top";

function Section({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}): ReactElement {
  return (
    <section className="min-w-0">
      <h4 className="text-control text-ink">{title}</h4>
      <div className="mt-2">{children}</div>
    </section>
  );
}

function labelList(labels: readonly string[]): string {
  if (labels.length === 0) return "No labels";
  const shown = labels.slice(0, LABELS_SHOWN).join(", ");
  const rest = labels.length - LABELS_SHOWN;
  return rest > 0 ? `${shown} and ${rest} more` : shown;
}

function PortTable({
  kind,
  ports,
}: {
  kind: "Input" | "Output";
  ports: readonly ImportedPort[];
}): ReactElement {
  const noun = kind.toLowerCase();
  return (
    <table className={TABLE}>
      <thead>
        <tr className="border-b border-rule">
          <th scope="col" className={HEAD}>
            CircuitVerse {noun}
          </th>
          <th scope="col" className={HEAD}>
            GateQuest {noun}
          </th>
        </tr>
      </thead>
      <tbody>
        {ports.map((port) => (
          <tr key={port.nodeId} className="border-b border-rule last:border-0">
            <td className={cx(CELL, "wrap-anywhere text-ink")}>
              {elementName(kind, port.cvElementIndex, port.label)}
              {port.label === null ? (
                <span className="text-graphite"> (no label)</span>
              ) : null}
            </td>
            <td className={cx(CELL, "whitespace-nowrap")}>
              {kind} bit {port.index}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

type ElementStatus = "understood" | "ignored" | "unsupported";

const STATUS_WORDS: Record<ElementStatus, string> = {
  understood: "Understood",
  ignored: "Skipped, no logic",
  unsupported: "Not supported",
};

function ElementTable({ report }: { report: ImportReport }): ReactElement {
  const rows: { status: ElementStatus; group: ElementGroup }[] = [
    ...report.understood.map((group) => ({
      status: "understood" as const,
      group,
    })),
    ...report.ignored.map((group) => ({ status: "ignored" as const, group })),
    ...report.unsupported.map((group) => ({
      status: "unsupported" as const,
      group,
    })),
  ];
  if (rows.length === 0) {
    return (
      <p className="text-meta text-graphite">
        The importer stopped before it read the elements.
      </p>
    );
  }
  return (
    <div className="relative overflow-x-auto">
      <table className={TABLE}>
        <thead>
          <tr className="border-b border-rule">
            <th scope="col" className={HEAD}>
              Element
            </th>
            <th scope="col" className={HEAD}>
              Count
            </th>
            <th scope="col" className={HEAD}>
              Status
            </th>
            <th scope="col" className={HEAD}>
              Labels in the file
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ status, group }) => (
            <tr
              key={`${status}:${group.type}`}
              className="border-b border-rule last:border-0"
            >
              <td className={cx(CELL, "text-ink")}>{group.type}</td>
              <td className={cx(CELL, "font-mono tabular-nums")}>
                {grouped(group.count)}
              </td>
              <td
                className={cx(
                  CELL,
                  "whitespace-nowrap",
                  status === "unsupported" ? "text-fault-ink" : "text-graphite",
                )}
              >
                {STATUS_WORDS[status]}
              </td>
              <td className={cx(CELL, "min-w-28 text-graphite wrap-anywhere")}>
                {labelList(group.labels)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type CheckTone = "pass" | "fault" | "plain";

interface CheckWords {
  text: string;
  tone: CheckTone;
}

function verificationWords(report: ImportReport): CheckWords {
  const { verification, inputs } = report;
  if (verification === null) {
    return {
      text: "Not run: the importer stopped before it built the NAND circuit.",
      tone: "plain",
    };
  }
  if (verification.equivalent) {
    return {
      text: `All ${plural(verification.rows, "input row")} match: the NAND circuit gives the same outputs as the CircuitVerse gates.`,
      tone: "pass",
    };
  }
  const rows = verification.mismatchedRows
    .map((row) => packedRow(row, inputs.length))
    .join(", ");
  return {
    text: `The NAND circuit differs from the CircuitVerse gates on ${plural(verification.mismatchedRows.length, "row")}: inputs ${rows}.`,
    tone: "fault",
  };
}

/** A failing testbench row is the CircuitVerse circuit disagreeing with its own saved tests. */
function testbenchWords(report: ImportReport): CheckWords {
  const { testbench } = report;
  if (testbench === null) {
    return {
      text: "This circuit has no CircuitVerse testbench saved with it.",
      tone: "plain",
    };
  }
  if (testbench.rows === 0) {
    return {
      text: "Saved with the circuit but not replayed. The notes below say why.",
      tone: "plain",
    };
  }
  return {
    text: `${grouped(testbench.passed)} of ${plural(testbench.rows, "row")} passed when replayed on the CircuitVerse gates.`,
    tone: testbench.passed === testbench.rows ? "pass" : "fault",
  };
}

const TONE_TEXT: Record<CheckTone, string> = {
  pass: "text-pass-ink",
  fault: "text-fault-ink",
  plain: "text-ink",
};

function Checks({ report }: { report: ImportReport }): ReactElement {
  const verification = verificationWords(report);
  const testbench = testbenchWords(report);
  return (
    <dl className="grid gap-x-6 gap-y-3 text-meta sm:grid-cols-[max-content_minmax(0,1fr)]">
      <dt className="text-graphite">NAND gates</dt>
      <dd className="font-mono text-ink tabular-nums">
        {grouped(report.nandCount)}
      </dd>
      <dt className="text-graphite">Equivalence check</dt>
      <dd className={TONE_TEXT[verification.tone]}>{verification.text}</dd>
      <dt className="text-graphite">CircuitVerse testbench</dt>
      <dd className={TONE_TEXT[testbench.tone]}>{testbench.text}</dd>
      {report.nets !== null ? (
        <>
          <dt className="text-graphite">Wiring</dt>
          <dd className="text-ink">
            {plural(report.nets, "connected net")} read from the file
          </dd>
        </>
      ) : null}
    </dl>
  );
}

function IssueList({
  issues,
}: {
  issues: readonly ImportIssue[];
}): ReactElement {
  if (issues.length === 0) {
    return (
      <p className="text-meta text-graphite">
        Nothing was left out of this import.
      </p>
    );
  }
  return (
    <ul className="space-y-2 text-meta">
      {issues.map((issue, position) => {
        const error = issue.severity === "error";
        const Icon = error ? IconFault : IconInfo;
        return (
          <li
            // Issues have no id; the importer reports them in a fixed order.
            key={`${position}:${issue.code}`}
            className="flex gap-2"
          >
            <Icon
              size={16}
              className={cx(
                "mt-px shrink-0",
                error ? "text-fault-ink" : "text-graphite",
              )}
            />
            <span className="min-w-0 wrap-anywhere">
              <span className="sr-only">{error ? "Error: " : "Note: "}</span>
              {issue.message}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

const STEP_WORDS: Record<string, string> = {
  nand: "NAND of its inputs",
  not: "inverter",
  or: "OR stage",
  x0: "XOR stage 1 of 4",
  x1: "XOR stage 2 of 4",
  x2: "XOR stage 3 of 4",
  x3: "XOR stage 4 of 4",
  out: "copy placed last, so the processor reads it as the output",
  buf0: "inverter for an output wired straight to an input",
};

function Provenance({
  report,
  circuit,
}: {
  report: ImportReport;
  circuit: Circuit;
}): ReactElement {
  const nands = circuit.nodes.filter((node) => node.kind === "NAND");
  return (
    <details className="text-meta">
      <summary className="cursor-pointer rounded-chip text-control text-ink">
        Where each NAND gate came from
      </summary>
      <div className="relative mt-2 overflow-x-auto">
        <table className={TABLE}>
          <thead>
            <tr className="border-b border-rule">
              <th scope="col" className={HEAD}>
                Gate
              </th>
              <th scope="col" className={HEAD}>
                CircuitVerse element
              </th>
              <th scope="col" className={HEAD}>
                Role
              </th>
            </tr>
          </thead>
          <tbody>
            {nands.map((node) => {
              const origin = report.provenance[node.id];
              return (
                <tr
                  key={node.id}
                  className="border-b border-rule last:border-0"
                >
                  <td className={cx(CELL, "whitespace-nowrap text-ink")}>
                    {nodeLabel(node)}
                  </td>
                  <td className={cx(CELL, "wrap-anywhere text-ink")}>
                    {origin
                      ? `${origin.cvType}[${origin.cvElementIndex}]${origin.cvLabel ? `, ${origin.cvLabel}` : ""}`
                      : "Unknown"}
                  </td>
                  <td className={cx(CELL, "text-graphite")}>
                    {origin?.step
                      ? (STEP_WORDS[origin.step] ?? origin.step)
                      : "Unknown"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </details>
  );
}

interface ImportReportPanelProps {
  report: ImportReport;
  /** The imported circuit, when the import succeeded. */
  circuit: Circuit | null;
}

/** What the importer read, how it mapped the ports, what it checked and what it left out. */
export function ImportReportPanel({
  report,
  circuit,
}: ImportReportPanelProps): ReactElement {
  const firstInput = report.inputs[0];
  return (
    <Panel
      title="Import report"
      titleAs="h3"
      description="What the importer read from the file, how it mapped the ports and what it checked."
    >
      <div className="space-y-6">
        {report.inputs.length > 0 && report.outputs.length > 0 ? (
          <Section title="Inputs and outputs">
            <div className="grid gap-4 sm:grid-cols-2">
              <PortTable kind="Input" ports={report.inputs} />
              <PortTable kind="Output" ports={report.outputs} />
            </div>
            {firstInput ? (
              <p className="mt-3 text-meta text-graphite">
                Bits are packed LSB-first: input bit 0 is the lowest bit of the
                input byte, so turning on only{" "}
                <span className="text-ink wrap-anywhere">
                  {elementName(
                    "Input",
                    firstInput.cvElementIndex,
                    firstInput.label,
                  )}
                </span>{" "}
                sends{" "}
                <span className="font-mono text-ink">
                  {packedRow(1, report.inputs.length)}
                </span>
                .
              </p>
            ) : null}
          </Section>
        ) : null}
        <Section title="Elements">
          <ElementTable report={report} />
        </Section>
        <Section title="Checks">
          <Checks report={report} />
        </Section>
        <Section title="Notes">
          <IssueList issues={report.issues} />
        </Section>
        {circuit ? <Provenance report={report} circuit={circuit} /> : null}
      </div>
    </Panel>
  );
}
