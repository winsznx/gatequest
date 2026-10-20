"use client";

import type { ImportReport } from "@gatequest/circuitverse";
import type { CuratedModule } from "@gatequest/content";
import {
  type Circuit,
  type CircuitNode,
  compile,
  evaluate,
} from "@gatequest/logic";
import { type Bit, bitsToIndex } from "@gatequest/tapeout";
import { useRouter } from "next/navigation";
import { type ReactElement, useMemo, useState } from "react";
import { CircuitEditor } from "@/components/editor/circuit-editor";
import { SignalBoardScene } from "@/components/machine/signal-board-scene";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { Panel } from "@/components/ui/panel";
import { sameBits } from "@/lib/bits";
import type {
  ChainRead,
  MachinePort,
  MachineState,
  OutputPhrases,
} from "@/lib/machine-state";
import { curatedModuleLabel, moduleRef } from "@/lib/module-machine";
import { type ChainTable, useChainTable } from "@/lib/use-chain-read";
import { findCuratedMatches } from "./curated-matches";
import {
  FREE_WORKSHOP_HREF,
  freeCircuitPayload,
  handOffToWorkshop,
} from "./free-circuit-handoff";
import { ImportReportPanel } from "./import-report-panel";
import { plural } from "./import-text";
import { NetlistIdentity } from "./netlist-identity";
import { saveFile } from "./save-file";
import { type ChainColumn, TruthTablePreview } from "./truth-table-preview";

type IoNode = Extract<CircuitNode, { kind: "INPUT" | "OUTPUT" }>;

function portsOf(circuit: Circuit, kind: IoNode["kind"]): MachinePort[] {
  return circuit.nodes
    .filter((node): node is IoNode => node.kind === kind)
    .toSorted((a, b) => a.index - b.index)
    .map((node) => ({ name: node.name, label: node.label }));
}

function lampPhrases(label: string): OutputPhrases {
  return {
    on: `${label} on`,
    off: `${label} off`,
    floating: `${label} has no signal`,
  };
}

/**
 * The board's X Layer readout comes from the comparison read, which asked for every row
 * at one block. It shows a value only for the row that matches the switches exactly.
 */
function boardRead(table: ChainTable, bits: Bit[]): ChainRead {
  switch (table.status) {
    case "idle":
      return { status: "idle" };
    case "pending":
      return { status: "pending", inputs: bits, startedAt: table.startedAt };
    case "error":
      return {
        status: "error",
        inputs: bits,
        code: table.code,
        message: table.message,
        retryable: table.retryable,
      };
    case "done": {
      const evaluation = table.rows.find((row) => sameBits(row.inputs, bits));
      return evaluation
        ? { status: "done", inputs: bits, evaluation }
        : { status: "idle" };
    }
  }
}

function fileSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "circuit";
}

const NO_PALETTE = { nand: false, modules: [] };

/** The wiring preview is read-only, so its edit callbacks have nothing to do. */
const ignore = (): void => undefined;

interface ImportedCircuitProps {
  circuit: Circuit;
  report: ImportReport;
  fileName: string;
}

/**
 * A successful import: the circuit on a signal board, its netlist identity, the truth
 * table, the NAND wiring and the full report. Keyed by import, so switching outputs or
 * files starts with fresh switches and no comparison.
 */
export function ImportedCircuit({
  circuit,
  report,
  fileName,
}: ImportedCircuitProps): ReactElement {
  const router = useRouter();
  const inputs = useMemo(() => portsOf(circuit, "INPUT"), [circuit]);
  const outputs = useMemo(() => portsOf(circuit, "OUTPUT"), [circuit]);
  const compiled = useMemo(() => compile(circuit), [circuit]);
  const [bits, setBits] = useState<Bit[]>(() => inputs.map(() => 0));
  const [reference, setReference] = useState<CuratedModule | null>(null);
  const [handoffBlocked, setHandoffBlocked] = useState(false);
  const chain = useChainTable();

  const evaluation = evaluate(circuit, bits);
  const rows = report.truthTable;
  const matches = compiled.ok
    ? findCuratedMatches(
        compiled.bytes,
        rows.map((row) => row.lowered),
        inputs.length,
        outputs.length,
      )
    : null;

  const state: MachineState = {
    inputs: inputs.map((port, index) => ({ ...port, bit: bits[index] ?? 0 })),
    outputs: outputs.map((port) => ({
      ...port,
      phrases: lampPhrases(port.label),
    })),
    local: {
      source: "LOCAL_DRAFT",
      outputs: evaluation.outputs,
      subject: "the imported circuit",
    },
    chain: reference
      ? {
          source: "CHAIN_REFERENCE",
          target: {
            cpu: reference.cpu,
            id: BigInt(reference.circuitId),
            label: curatedModuleLabel(reference),
          },
          read: boardRead(chain.table, bits),
        }
      : null,
    driver: "local",
  };

  const chainColumn: ChainColumn | null =
    reference && chain.table.status === "done"
      ? { label: curatedModuleLabel(reference), rows: chain.table.rows }
      : null;

  function toggleInput(index: number): void {
    setBits((current) =>
      current.map((bit, i) => (i === index ? (bit === 1 ? 0 : 1) : bit)),
    );
  }

  function compareWith(module: CuratedModule): void {
    setReference(module);
    chain.request(
      moduleRef(module),
      rows.map((row) => row.inputs),
      module.nOut,
    );
  }

  function stopComparing(): void {
    setReference(null);
    chain.cancel();
  }

  function payload(): ReturnType<typeof freeCircuitPayload> {
    return freeCircuitPayload(circuit, fileName, report.scope.name);
  }

  function openInWorkshop(): void {
    if (!handOffToWorkshop(payload())) {
      setHandoffBlocked(true);
      return;
    }
    router.push(FREE_WORKSHOP_HREF);
  }

  function downloadJson(): void {
    saveFile(
      `${fileSlug(circuit.name)}.gatequest.json`,
      `${JSON.stringify(payload(), null, 2)}\n`,
      "application/json",
    );
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <h2 className="text-h2 wrap-anywhere">{circuit.name}</h2>
          <p className="mt-1 text-meta text-graphite">
            Rebuilt from {plural(report.nandCount, "NAND gate")} and checked on{" "}
            {plural(rows.length, "input row")}. It runs in this browser.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" onClick={openInWorkshop}>
            Open in workshop
          </Button>
          <Button onClick={downloadJson}>Download GateQuest JSON</Button>
        </div>
      </header>

      {handoffBlocked ? (
        <Notice
          tone="caution"
          live
          title="The workshop can't receive this circuit in this browser."
          onDismiss={() => setHandoffBlocked(false)}
        >
          This browser blocks session storage for this site, so the circuit
          can&apos;t be passed along. Download GateQuest JSON keeps a copy.
        </Notice>
      ) : null}

      {/* Capped so the board's switch rail stays in a 900px-tall window. */}
      <SignalBoardScene
        state={state}
        onToggleInput={toggleInput}
        bay={{ kind: "imported", gateCount: report.nandCount }}
        className="max-w-[45rem]"
      />

      <p className="max-w-measure text-meta text-graphite">
        GateQuest doesn&apos;t write CircuitVerse files. Download original file
        gives back the file you dropped, byte for byte, and Download GateQuest
        JSON saves this NAND circuit.
      </p>

      <NetlistIdentity
        compiled={compiled}
        matches={matches}
        rows={rows}
        width={inputs.length}
        reference={reference}
        table={chain.table}
        onCompare={compareWith}
        onStop={stopComparing}
      />

      <Panel
        title="Truth table"
        titleAs="h3"
        description={
          chainColumn
            ? `Every input row from the CircuitVerse gates, the NAND circuit and ${chainColumn.label}, read from X Layer. The highlighted row is the one on the board.`
            : "Every input row from the CircuitVerse gates and from the NAND circuit. The highlighted row is the one on the board."
        }
      >
        <TruthTablePreview
          report={report}
          currentRow={bitsToIndex(bits)}
          chain={chainColumn}
        />
      </Panel>

      <Panel
        title="NAND wiring"
        titleAs="h3"
        description="The rebuilt circuit, read-only. Its wires follow the switches on the board."
        bodyClassName="p-0 md:p-0"
      >
        <CircuitEditor
          circuit={circuit}
          evaluation={evaluation}
          onCommand={ignore}
          onUndo={ignore}
          onRedo={ignore}
          canUndo={false}
          canRedo={false}
          palette={NO_PALETTE}
          readOnly
          className="h-96 rounded-b-panel border-t border-rule"
        />
      </Panel>

      <ImportReportPanel report={report} circuit={circuit} />
    </div>
  );
}
