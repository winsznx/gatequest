import { CURATED_REGISTRY } from "@gatequest/content";
import type { Metadata } from "next";
import type { ReactElement } from "react";
import { formatBlock } from "@/components/machine/format";
import { ModuleLibrary } from "@/components/modules/module-library";
import { OpenCircuitForm } from "@/components/modules/open-circuit-form";

export const metadata: Metadata = {
  title: "Modules",
  description:
    "Published TapeOut circuits on X Layer that GateQuest uses as parts, credited to their chain addresses, each with a page that reads it live.",
};

export default function ModulesPage(): ReactElement {
  const registry = CURATED_REGISTRY;
  return (
    <div className="page-width py-10 md:py-14">
      <header className="max-w-measure">
        <h1 className="text-h1 md:text-h1-lg">Modules</h1>
        <p className="mt-4 text-graphite">
          Circuits other people taped out on X Layer that GateQuest uses as
          parts. Each one is credited to the address that taped it out and the
          processor it lives on. Open a module to read it live from X Layer.
        </p>
        <p className="mt-2 text-meta text-graphite">
          The details listed here were pinned at block{" "}
          <span className="font-mono text-ink">
            {formatBlock(BigInt(registry.pinnedAtBlock))}
          </span>{" "}
          on {registry.pinnedOn}. To read a circuit that is not listed,{" "}
          <a
            href="#open-circuit"
            className="rounded-chip text-ink underline decoration-graphite/50 underline-offset-2 hover:decoration-current"
          >
            open it by its processor address and id
          </a>
          .
        </p>
      </header>

      <ModuleLibrary modules={registry.modules} />

      <section
        id="open-circuit"
        aria-labelledby="open-circuit-title"
        className="mt-14 scroll-mt-6 border-t border-rule pt-10"
      >
        <h2 id="open-circuit-title" className="text-h2">
          Open any circuit
        </h2>
        <p className="mt-2 max-w-measure text-graphite">
          Every TapeOut circuit is named by its processor and its circuit id.
          GateQuest reads it from X Layer and shows its netlist and truth table.
        </p>
        <div className="mt-6 max-w-2xl">
          <OpenCircuitForm />
        </div>
      </section>
    </div>
  );
}
