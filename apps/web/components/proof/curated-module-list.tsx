import type { CuratedModule, CuratedRegistry } from "@gatequest/content";
import { X_LAYER } from "@gatequest/tapeout";
import type { ReactElement, ReactNode } from "react";
import { BlockLink, TextLink } from "@/components/modules/chain-values";
import { circuitPath } from "@/components/modules/circuit-target";
import { Fact, FactList } from "@/components/modules/fact-list";
import { functionName } from "@/components/modules/module-catalog";
import { HexValue } from "@/components/ui/hex-value";
import { curatedModuleLabel } from "@/lib/module-machine";
import { rpcHost } from "@/lib/rpc-host";

const COLUMNS = [
  "Module",
  "Processor",
  "Author, from its TapedOut event",
] as const;

type Column = (typeof COLUMNS)[number];

/** Each column's content for one module, shared by the table and the stacked list. */
function cellsOf(module: CuratedModule): Record<Column, ReactNode> {
  const explorer = X_LAYER.explorer;
  const name = curatedModuleLabel(module);
  return {
    Module: (
      <>
        <TextLink href={circuitPath(module.cpu, module.circuitId)}>
          {name}
        </TextLink>
        <span className="text-graphite">{functionName(module.function)}</span>
      </>
    ),
    Processor: (
      <>
        <span>
          {module.cpuName}, #{module.cpuIndex}
        </span>
        <HexValue
          value={module.cpu}
          label={`processor address of ${name}`}
          href={explorer.addressUrl(module.cpu)}
          className="whitespace-nowrap"
        />
      </>
    ),
    "Author, from its TapedOut event": module.author ? (
      <>
        <HexValue
          value={module.author.address}
          label={`author address of ${name}`}
          href={explorer.addressUrl(module.author.address)}
          className="whitespace-nowrap"
        />
        <span className="inline-flex items-center gap-1 whitespace-nowrap text-graphite">
          in
          <HexValue
            value={module.author.tapeoutTx}
            label={`tapeout transaction of ${name}`}
            href={explorer.txUrl(module.author.tapeoutTx)}
          />
        </span>
      </>
    ) : (
      <>
        <span className="text-graphite">
          No TapedOut event located. Owner now:
        </span>
        <HexValue
          value={module.currentOwner}
          label={`current owner address of ${name}`}
          href={explorer.addressUrl(module.currentOwner)}
          className="whitespace-nowrap"
        />
      </>
    ),
  };
}

/** Below md: one module as a stack of labelled values. */
function ModuleCard({ module }: { module: CuratedModule }): ReactElement {
  const cells = cellsOf(module);
  return (
    <dl className="grid gap-x-6 gap-y-3 p-4 sm:grid-cols-2">
      {COLUMNS.map((column) => (
        <div key={column} className="min-w-0">
          <dt className="text-meta-sm text-graphite">{column}</dt>
          <dd className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-meta text-ink">
            {cells[column]}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** The curated registry's provenance: where and when it was pinned, and who taped out each module. */
export function CuratedModuleList({
  registry,
}: {
  registry: CuratedRegistry;
}): ReactElement {
  return (
    <>
      <FactList className="max-w-3xl">
        <Fact label="Pinned at block">
          <BlockLink block={registry.pinnedAtBlock} />
          <span className="text-graphite">on {registry.pinnedOn}</span>
        </Fact>
        <Fact label="Block hash">
          <HexValue
            value={registry.pinnedBlockHash}
            label="pinned block hash"
            head={8}
            tail={6}
          />
        </Fact>
        <Fact label="Read through">
          <span className="font-mono">
            {registry.rpcUrls.map(rpcHost).join(", ")}
          </span>
        </Fact>
        <Fact label="Raw reads">
          <span className="break-all font-mono">{registry.evidence}</span>
        </Fact>
      </FactList>
      <p className="mt-4 max-w-measure text-graphite">
        Every value was read from X Layer at that block. Each truth table holds
        eval's answer for every input row, and each one matched GateQuest's
        local TAP-02 evaluator. Authors come from each circuit's TapedOut event.
        Names, keys and groups are GateQuest's own.
      </p>
      <ul className="mt-6 divide-y divide-rule rounded-panel border border-rule bg-paper md:hidden">
        {registry.modules.map((module) => (
          <li key={module.key}>
            <ModuleCard module={module} />
          </li>
        ))}
      </ul>
      <div className="mt-6 hidden overflow-x-auto rounded-panel border border-rule bg-paper md:block">
        <table className="w-full border-collapse text-left">
          <caption className="sr-only">
            Modules GateQuest uses, with their processors and authors
          </caption>
          <thead>
            <tr className="text-meta-sm text-graphite">
              {COLUMNS.map((column) => (
                <th
                  key={column}
                  scope="col"
                  className="px-4 pt-3 pb-2 font-medium"
                >
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {registry.modules.map((module) => {
              const cells = cellsOf(module);
              return (
                <tr key={module.key} className="border-t border-rule align-top">
                  {COLUMNS.map((column) => (
                    <td key={column} className="px-4 py-3">
                      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-meta text-ink">
                        {cells[column]}
                      </span>
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
