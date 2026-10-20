"use client";

import {
  type Circuit,
  checkMission,
  evaluate,
  type MissionRowResult,
  type ModuleBinding,
  type Signal,
  validate,
} from "@gatequest/logic";
import { type Bit, packBits } from "@gatequest/tapeout";
import { type ReactElement, useState } from "react";
import { CircuitEditor } from "@/components/editor/circuit-editor";
import { Button } from "@/components/ui/button";
import { cx } from "@/components/ui/class-names";
import { Panel } from "@/components/ui/panel";
import { SourceLabel } from "@/components/ui/source-label";
import { Switch } from "@/components/ui/switch";
import { ValuePill } from "@/components/ui/value-pill";
import { useCircuitHistory } from "@/lib/use-circuit-history";
import { ExampleBadge } from "../example-badge";

const STARTER: Circuit = {
  schemaVersion: 1,
  id: "styleguide-mission-1",
  name: "Loading gate",
  nodes: [
    {
      id: "sensorA",
      kind: "INPUT",
      name: "sensorA",
      label: "Sensor A",
      index: 0,
      position: { x: 0, y: 0 },
    },
    {
      id: "sensorB",
      kind: "INPUT",
      name: "sensorB",
      label: "Sensor B",
      index: 1,
      position: { x: 0, y: 120 },
    },
    {
      id: "gateOpen",
      kind: "OUTPUT",
      name: "gateOpen",
      label: "Gate",
      index: 0,
      position: { x: 480, y: 60 },
    },
  ],
  wires: [],
};

const MISSION_TERMINALS = ["sensorA", "sensorB", "gateOpen"];

/** Mission 1 is AND: expected[packedInput] = [gate]. Row 3 is A=1, B=1 (0x03). */
const AND_EXPECTED: Bit[][] = [[0], [0], [0], [1]];

/**
 * Example state: a stand-in module for reviewing the chip drawing. The address is
 * the TAP-02 placeholder processor, not a chain address, and its truth table was
 * written here, not read from X Layer.
 */
const EXAMPLE_MODULE: ModuleBinding = {
  chainId: 196,
  cpu: "0x00000000000000000000000000000000000000aa",
  circuitId: "1",
  nIn: 2,
  nOut: 1,
  label: "Example AND",
  inputNames: ["a", "b"],
  outputNames: ["y"],
  truthTable: [[0], [0], [0], [1]],
};

type RowVerdict = "match" | "differs" | "no-signal";

/** A floating output is unfinished wiring, not a wrong answer, so it gets its own words. */
function rowVerdict(row: MissionRowResult): RowVerdict {
  if (row.pass) return "match";
  return row.outputs.some((value) => value === null) ? "no-signal" : "differs";
}

const ROW_VERDICT_WORDS: Record<RowVerdict, string> = {
  match: "Matches",
  differs: "Differs",
  "no-signal": "No signal",
};

const ROW_VERDICT_TONE: Record<RowVerdict, string> = {
  match: "text-pass-ink",
  differs: "text-fault-ink",
  "no-signal": "text-caution-ink",
};

function gateWords(value: Signal): string {
  if (value === null) return "No signal: the gate stays where it is";
  return value === 1 ? "Gate opens" : "Gate stays shut";
}

export function EditorPlayground(): ReactElement {
  const history = useCircuitHistory(STARTER);
  const [inputs, setInputs] = useState<[Bit, Bit]>([1, 0]);
  const [withModule, setWithModule] = useState(false);
  const [readOnly, setReadOnly] = useState(false);
  const [showIssues, setShowIssues] = useState(false);

  const circuit = history.circuit;
  const evaluation = evaluate(circuit, inputs);
  const check = checkMission(circuit, AND_EXPECTED);
  const issues = validate(circuit).filter(
    (issue) => issue.severity === "error",
  );
  const highlighted = showIssues
    ? issues.flatMap((issue) => issue.nodeIds ?? [])
    : [];
  const gate = evaluation.outputs[0] ?? null;
  const matching = check.rows.filter((row) => row.pass).length;

  function setInput(index: 0 | 1, on: boolean): void {
    const bit: Bit = on ? 1 : 0;
    setInputs(index === 0 ? [bit, inputs[1]] : [inputs[0], bit]);
  }

  return (
    <div className="mt-10 grid gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
      <section aria-labelledby="editor-title" className="min-w-0">
        <div className="flex flex-wrap items-center gap-3">
          <h2 id="editor-title" className="text-h3">
            Loading gate, Mission 1
          </h2>
          <ExampleBadge />
        </div>
        <p className="mt-1 max-w-measure text-meta text-graphite">
          Wire Sensor A and Sensor B through NAND gates so the gate opens only
          when both sensors are on.
        </p>
        <CircuitEditor
          className="mt-4 h-[26rem] overflow-hidden rounded-panel border border-rule sm:h-[min(72vh,620px)] sm:min-h-[440px]"
          circuit={circuit}
          evaluation={evaluation}
          onCommand={history.dispatch}
          onUndo={history.undo}
          onRedo={history.redo}
          canUndo={history.canUndo}
          canRedo={history.canRedo}
          palette={{ nand: true, modules: withModule ? [EXAMPLE_MODULE] : [] }}
          readOnly={readOnly}
          lockedNodeIds={MISSION_TERMINALS}
          highlightNodeIds={highlighted}
        />
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
          <Switch
            label="Read only"
            checked={readOnly}
            onCheckedChange={setReadOnly}
          />
          <Switch
            label="Example module in palette"
            checked={withModule}
            onCheckedChange={setWithModule}
          />
          <Switch
            label="Highlight parts with errors"
            checked={showIssues}
            onCheckedChange={setShowIssues}
          />
          <Button
            size="sm"
            variant="quiet"
            onClick={() => history.reset(STARTER)}
          >
            Reset circuit
          </Button>
        </div>
        {withModule && (
          <p className="mt-2 max-w-measure text-meta text-graphite">
            The example module is a local stand-in with a placeholder processor
            address. It was not read from X Layer.
          </p>
        )}
        {showIssues && (
          <ul className="mt-3 max-w-measure list-disc space-y-1 pl-5 text-meta text-graphite">
            {issues.length === 0 ? (
              <li>No errors in this circuit.</li>
            ) : (
              issues.map((issue) => (
                <li key={`${issue.code}:${issue.message}`}>{issue.message}</li>
              ))
            )}
          </ul>
        )}
      </section>

      <aside className="space-y-4" aria-label="Live result">
        <Panel title="Inputs" titleAs="h3">
          <div className="flex flex-col items-start gap-1">
            <Switch
              label="Sensor A"
              checked={inputs[0] === 1}
              onCheckedChange={(on) => setInput(0, on)}
            />
            <Switch
              label="Sensor B"
              checked={inputs[1] === 1}
              onCheckedChange={(on) => setInput(1, on)}
            />
          </div>
          <p className="mt-3 text-meta text-graphite">
            Packed for the processor, LSB first:{" "}
            <span className="font-mono text-ink">{packBits(inputs)}</span>
          </p>
        </Panel>

        <Panel
          title="Output"
          titleAs="h3"
          actions={<SourceLabel source="LOCAL_DRAFT" size="sm" />}
        >
          <div className="flex items-center gap-3">
            <ValuePill value={gate} label="Gate" />
            <span>{gateWords(gate)}</span>
          </div>
        </Panel>

        <Panel
          title="Truth table"
          titleAs="h3"
          description={`${matching} of ${check.rows.length} rows match AND`}
        >
          <table className="w-full text-left text-meta">
            <thead className="text-graphite">
              <tr>
                <th scope="col" className="pb-2 font-medium">
                  A
                </th>
                <th scope="col" className="pb-2 font-medium">
                  B
                </th>
                <th scope="col" className="pb-2 font-medium">
                  Gate
                </th>
                <th scope="col" className="pb-2 font-medium">
                  AND
                </th>
                <th scope="col" className="pb-2 font-medium">
                  Row
                </th>
              </tr>
            </thead>
            <tbody className="font-mono">
              {check.rows.map((row) => {
                const verdict = rowVerdict(row);
                return (
                  <tr key={row.index} className="border-rule border-t">
                    <td className="py-1.5">{row.inputs[0]}</td>
                    <td className="py-1.5">{row.inputs[1]}</td>
                    <td className="py-1.5">
                      <ValuePill size="sm" value={row.outputs[0] ?? null} />
                    </td>
                    <td className="py-1.5">{row.expected[0]}</td>
                    <td
                      className={cx(
                        "py-1.5 font-sans",
                        ROW_VERDICT_TONE[verdict],
                      )}
                    >
                      {ROW_VERDICT_WORDS[verdict]}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="mt-3 text-meta">
            {check.passed ? (
              <span className="text-pass-ink">
                Mission check passed on every row.
              </span>
            ) : (
              <span className="text-graphite">
                Mission check not passed yet.
              </span>
            )}
          </p>
        </Panel>
      </aside>
    </div>
  );
}
