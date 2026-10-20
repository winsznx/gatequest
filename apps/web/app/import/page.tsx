import { IMPORT_LIMITS } from "@gatequest/circuitverse";
import type { Metadata } from "next";
import type { ReactElement } from "react";
import { CircuitVerseImporter } from "@/components/import/circuitverse-importer";
import { GATE_WORDS } from "@/components/import/import-text";

export const metadata: Metadata = {
  title: "Import from CircuitVerse",
  description:
    "Rebuild a circuit from a CircuitVerse .cv file with NAND gates, check it on every input row, and run it on a signal board.",
};

function wordList(words: readonly string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

const { inputs, outputs } = IMPORT_LIMITS;

export default function ImportPage(): ReactElement {
  return (
    <div className="page-width py-10 md:py-14">
      <header>
        <h1 className="text-h1 md:text-h1-lg">Import a CircuitVerse circuit</h1>
        <p className="mt-4 max-w-measure text-graphite">
          Drop a project file saved from CircuitVerse. GateQuest rebuilds one of
          its circuits from NAND gates, checks the rebuild on every input row,
          and wires it to a signal board you can switch.
        </p>
      </header>

      <CircuitVerseImporter className="mt-8" />

      <section
        aria-labelledby="import-scope-title"
        className="mt-12 max-w-measure border-t border-rule pt-8"
      >
        <h2 id="import-scope-title" className="text-h3">
          What the importer reads
        </h2>
        <ul className="mt-3 list-disc space-y-1.5 pl-5 text-graphite">
          <li>
            One circuit at a time, with {inputs.min} to {inputs.max} inputs and{" "}
            {outputs.min} or {outputs.max} outputs, all 1 bit wide.
          </li>
          <li>
            Input and Output elements and the gates {wordList(GATE_WORDS)}.
          </li>
          <li>
            Annotations such as text, rectangles and arrows are skipped.
            Flip-flops, clocks, subcircuits, tunnels and multi-bit parts stop a
            circuit from importing, and the importer names each one.
          </li>
          <li>
            Classic CircuitVerse saves only. The newer Canonical v1 export
            isn&apos;t supported yet.
          </li>
          <li>
            GateQuest doesn&apos;t write .cv files. It gives back your original
            file unchanged, or the rebuilt circuit as GateQuest JSON.
          </li>
        </ul>
      </section>
    </div>
  );
}
