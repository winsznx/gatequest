import type {
  Address,
  CircuitClosure,
  CircuitInfo,
  Element,
} from "@gatequest/tapeout";
import type { ReactElement } from "react";
import { cx } from "@/components/ui/class-names";
import { HexValue } from "@/components/ui/hex-value";
import { IconFault, IconPass } from "@/components/ui/icons";
import { Notice } from "@/components/ui/notice";
import { Panel } from "@/components/ui/panel";
import { Pending, ScrollRegion, TextLink, Unread } from "./chain-values";
import {
  analyseNetlist,
  describeRecords,
  type NetlistAnalysis,
  outputRange,
} from "./circuit-analysis";
import { circuitPath } from "./circuit-target";
import { Fact, FactList } from "./fact-list";
import { countOf, formatInteger } from "./format";
import type { ReadStep } from "./use-circuit-reads";

/** Records listed on the page; a longer netlist is summarized past this. */
const MAX_RECORDS = 200;

export type CircuitNamer = (cpu: Address, id: bigint) => string;

export interface NetlistPanelProps {
  closure: ReadStep<CircuitClosure>;
  info: ReadStep<CircuitInfo>;
  circuitId: string;
  nameOf: CircuitNamer;
  /** Who taped a circuit out, from a pinned TapedOut log; null when none is pinned. */
  authorOf: (cpu: Address, id: bigint) => Address | null;
  className?: string;
}

function signals(values: readonly number[]): string {
  return values.join(", ");
}

function SignalMap({ closure }: { closure: CircuitClosure }): ReactElement {
  const { nIn, nOut } = closure.root;
  const outputs = outputRange(closure.root);
  const inputs =
    nIn === 0
      ? "There are no inputs."
      : nIn === 1
        ? "Input 0 is signal 2."
        : `Inputs 0 to ${nIn - 1} are signals 2 to ${nIn + 1}.`;
  const out =
    nOut === 1
      ? `The output is signal ${outputs.last}, the last one produced.`
      : `Outputs 0 to ${nOut - 1} are signals ${outputs.first} to ${outputs.last}, the last ${formatInteger(nOut)} produced.`;
  return (
    <span className="max-w-measure">
      Signals 0 and 1 are the constants 0 and 1. {inputs} Each record's outputs
      take the next numbers. {out}
    </span>
  );
}

function Flattened({
  analysis,
  info,
}: {
  analysis: NetlistAnalysis;
  info: ReadStep<CircuitInfo>;
}): ReactElement {
  if (!analysis.flattened.ok) {
    return <Unread>Not counted: {analysis.flattened.reason}</Unread>;
  }
  const { gateCount, nState } = analysis.flattened.value;
  const counted = `${countOf(gateCount, "gate")} and ${countOf(nState, "state bit")} with every REF expanded, counted in this browser.`;
  if (info.status !== "done") return <span>{counted}</span>;
  const agrees =
    info.value.gateCount === gateCount && info.value.nState === nState;
  return (
    <>
      <span>{counted}</span>
      <span
        className={cx(
          "inline-flex items-center gap-1",
          agrees ? "text-pass-ink" : "font-semibold text-fault-ink",
        )}
      >
        {agrees ? (
          <IconPass size={14} className="shrink-0" />
        ) : (
          <IconFault size={14} className="shrink-0" />
        )}
        {agrees
          ? "circuitInfo reports the same."
          : `circuitInfo reports ${countOf(info.value.gateCount, "gate")} and ${countOf(info.value.nState, "state bit")}.`}
      </span>
    </>
  );
}

function RecordName({
  element,
  nameOf,
}: {
  element: Element;
  nameOf: CircuitNamer;
}): ReactElement {
  if (element.op !== "REF") {
    return <span className="font-mono">{element.op}</span>;
  }
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-1.5">
      <span className="font-mono">REF</span>
      <TextLink href={circuitPath(element.cpu, element.id)}>
        {nameOf(element.cpu, element.id)}
      </TextLink>
      <span className="text-graphite">
        ({element.nIns} in, {element.nOuts} out)
      </span>
    </span>
  );
}

function reads(element: Element): string {
  switch (element.op) {
    case "NAND":
      return signals([element.a, element.b]);
    case "LATCH":
      return `${element.d}, after the beat`;
    case "REF":
      return element.ins.length === 0 ? "nothing" : signals(element.ins);
  }
}

function RecordTable({
  closure,
  nameOf,
}: {
  closure: CircuitClosure;
  nameOf: CircuitNamer;
}): ReactElement {
  const { shown, hidden } = describeRecords(closure.root, MAX_RECORDS);
  const header = "px-2 py-2 font-medium";
  return (
    <>
      <ScrollRegion
        label="Netlist records"
        className="mt-4 max-h-128 rounded-control border border-rule"
      >
        <table className="w-full min-w-max border-collapse text-left text-meta">
          <caption className="sr-only">
            Netlist records in evaluation order, with the signals each one reads
            and produces
          </caption>
          <thead className="sticky top-0 bg-paper">
            <tr className="border-b border-rule text-graphite">
              <th scope="col" className={header}>
                Record
              </th>
              <th scope="col" className={header}>
                Element
              </th>
              <th scope="col" className={header}>
                Reads signals
              </th>
              <th scope="col" className={header}>
                Produces
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-rule">
            {shown.map((record) => (
              <tr key={record.index}>
                <td className="px-2 py-1.5 font-mono text-graphite">
                  {record.index}
                </td>
                <td className="px-2 py-1.5">
                  <RecordName element={record.element} nameOf={nameOf} />
                </td>
                <td className="px-2 py-1.5 font-mono">
                  {reads(record.element)}
                </td>
                <td className="px-2 py-1.5 font-mono">
                  {signals(record.produces)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollRegion>
      {hidden > 0 ? (
        <p className="mt-2 text-meta text-graphite">
          Showing the first {formatInteger(MAX_RECORDS)} of{" "}
          {countOf(closure.root.elements.length, "record")}. The other{" "}
          {formatInteger(hidden)} are left out of this list.
        </p>
      ) : null}
    </>
  );
}

function Wellformedness({
  analysis,
}: {
  analysis: NetlistAnalysis;
}): ReactElement {
  if (analysis.issues.length === 0) {
    return (
      <Notice tone="pass" title="Well-formed under TAP-02.">
        checkNetlistBytes found no issues, as expected for a circuit a
        registered processor accepted.
      </Notice>
    );
  }
  return (
    <Notice
      tone="fault"
      title={`checkNetlistBytes found ${countOf(analysis.issues.length, "issue")}.`}
    >
      <ul className="mt-1 list-disc space-y-1 pl-5 text-ink">
        {analysis.issues.map((issue) => (
          <li
            key={`${issue.code}-${issue.element ?? "circuit"}-${issue.offset ?? ""}`}
          >
            <span className="font-mono">{issue.code}</span>: {issue.message}
          </li>
        ))}
      </ul>
    </Notice>
  );
}

function RefChildren({
  closure,
  nameOf,
  authorOf,
}: {
  closure: CircuitClosure;
  nameOf: CircuitNamer;
  authorOf: (cpu: Address, id: bigint) => Address | null;
}): ReactElement | null {
  if (closure.refs.length === 0) return null;
  return (
    <div className="mt-5">
      <h3 className="text-control text-ink">Circuits it uses through REF</h3>
      <p className="mt-1 text-meta text-graphite">
        Every circuit reachable from this one, nested ones included, each read
        from its own processor, with who taped it out where GateQuest pinned
        that from its TapedOut log. A REF to a contract the TapeOut factory has
        not registered is not read and shows up as an issue above.
      </p>
      <ul className="mt-2 space-y-1 text-meta">
        {closure.refs.map((child) => {
          const author = authorOf(child.cpu, child.id);
          return (
            <li key={`${child.cpu.toLowerCase()}#${child.id}`}>
              <TextLink href={circuitPath(child.cpu, child.id)}>
                {nameOf(child.cpu, child.id)}
              </TextLink>
              {author === null ? (
                <span className="text-graphite">, author not pinned</span>
              ) : (
                <>
                  <span className="text-graphite">, by </span>
                  <HexValue value={author} label="author address" size="sm" />
                </>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function NetlistPanel({
  closure,
  info,
  circuitId,
  nameOf,
  authorOf,
  className,
}: NetlistPanelProps): ReactElement {
  if (closure.status !== "done") {
    return (
      <Panel title="Netlist" className={className}>
        {closure.status === "pending" ? (
          <Pending>Reading the netlist and every circuit it uses</Pending>
        ) : (
          <Unread>Not read: {closure.message}</Unread>
        )}
      </Panel>
    );
  }
  const analysis = analyseNetlist(closure.value);
  return (
    <Panel
      title="Netlist"
      description={`${countOf(closure.value.root.elements.length, "record")} in ${countOf(analysis.byteLength, "byte")}, read with netlist(${circuitId}) and decoded in this browser.`}
      className={className}
    >
      <FactList>
        <Fact label="keccak256">
          <HexValue value={analysis.digest} label="netlist digest" />
        </Fact>
        <Fact label="Signals">
          <SignalMap closure={closure.value} />
        </Fact>
        <Fact label="Flattened">
          <Flattened analysis={analysis} info={info} />
        </Fact>
      </FactList>
      <div className="mt-4">
        <Wellformedness analysis={analysis} />
      </div>
      <RefChildren
        closure={closure.value}
        nameOf={nameOf}
        authorOf={authorOf}
      />
      <RecordTable closure={closure.value} nameOf={nameOf} />
    </Panel>
  );
}
