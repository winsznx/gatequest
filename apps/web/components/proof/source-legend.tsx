import type { ReactElement } from "react";
import {
  SourceLabel,
  type SourceLabelKind,
} from "@/components/ui/source-label";

interface LegendEntry {
  source: SourceLabelKind;
  meaning: string;
}

/** One sentence per label: where the value under it was computed. */
const ENTRIES: readonly LegendEntry[] = [
  {
    source: "LOCAL_DRAFT",
    meaning:
      "GateQuest simulates your unpublished circuit in this browser and sends nothing to X Layer.",
  },
  {
    source: "LOCAL_REF_PREVIEW",
    meaning:
      "Published modules simulated in this browser from their truth tables, rather than evaluated on X Layer. A curated module's table was pinned from X Layer; a circuit a link names gets its table from this browser's run of the netlist read from X Layer.",
  },
  {
    source: "CHAIN_REFERENCE",
    meaning:
      "What eval returned for a published TapeOut circuit on X Layer mainnet (chain 196), together with the block it ran at.",
  },
  {
    source: "CHAIN_USER_PUBLISHED",
    meaning:
      "What eval returns for a circuit you taped out from your own wallet, shown only after GateQuest has read it back from X Layer.",
  },
  {
    source: "CHAIN_PARENT_REF_VERIFIED",
    meaning:
      "What eval returned for a deployed parent circuit whose netlist GateQuest read back and found to REF a circuit by another author.",
  },
  {
    source: "pending",
    meaning:
      "A read is on its way to X Layer, and nothing is labelled as on chain until its answer arrives.",
  },
  {
    source: "unavailable",
    meaning:
      "The read failed or timed out, and GateQuest shows no local value in its place.",
  },
];

export function SourceLegend(): ReactElement {
  return (
    <dl className="divide-y divide-rule rounded-panel border border-rule bg-paper">
      {ENTRIES.map((entry) => (
        <div
          key={entry.source}
          className="grid gap-2 p-4 sm:grid-cols-[16rem_minmax(0,1fr)] sm:items-baseline sm:gap-6"
        >
          <dt>
            <SourceLabel source={entry.source} />
          </dt>
          <dd className="max-w-measure text-graphite">{entry.meaning}</dd>
        </div>
      ))}
    </dl>
  );
}
