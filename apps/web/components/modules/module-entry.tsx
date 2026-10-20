import type { CuratedModule } from "@gatequest/content";
import { X_LAYER } from "@gatequest/tapeout";
import Link from "next/link";
import type { ReactElement, ReactNode } from "react";
import { ModuleChip } from "@/components/machine/module-chip";
import type { ModuleChipData } from "@/components/machine/types";
import { cx } from "@/components/ui/class-names";
import { truncateMiddle } from "@/components/ui/format-hex";
import { HexValue } from "@/components/ui/hex-value";
import { curatedModuleLabel } from "@/lib/module-machine";
import { TextLink } from "./chain-values";
import { circuitKey, circuitPath } from "./circuit-target";
import { Fact, FactList } from "./fact-list";
import { functionName, pinSummary } from "./module-catalog";

export function chipFor(module: CuratedModule): ModuleChipData {
  return {
    label: module.label,
    circuitId: module.circuitId,
    cpu: module.cpu,
    nIn: module.nIn,
    nOut: module.nOut,
    owner: module.currentOwner,
    cpuName: module.cpuName,
  };
}

function gateWords(module: CuratedModule): string {
  const gates = `${module.gateCount} NAND gate${module.gateCount === 1 ? "" : "s"}`;
  return module.refs.length > 0
    ? `${gates} once its REFs are flattened`
    : gates;
}

/** A parts tray with the wiring board's dot grid, so a chip reads as a part to pick up. */
export function ChipTray({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}): ReactElement {
  return (
    <div
      className={cx(
        "flex items-center justify-center rounded-control border border-rule bg-tray bg-[radial-gradient(var(--rule)_1px,transparent_1.5px)] bg-size-[12px_12px] px-4 py-5",
        className,
      )}
    >
      {children}
    </div>
  );
}

export interface ModuleEntryProps {
  module: CuratedModule;
  /** Curated modules by circuitKey, to name the circuits a composition REFs. */
  byKey: ReadonlyMap<string, CuratedModule>;
}

/**
 * One curated module: its chip, what it computes and who it is credited to. The title is
 * the way into its live page. The block the registry was pinned at is the same for every
 * module, so the page says it once, above the list.
 */
export function ModuleEntry({ module, byKey }: ModuleEntryProps): ReactElement {
  const explorer = X_LAYER.explorer;
  const title = curatedModuleLabel(module);
  return (
    <article className="grid gap-4 p-4 sm:grid-cols-[12.5rem_minmax(0,1fr)] md:gap-6 md:p-5">
      <ChipTray className="self-start max-sm:hidden">
        <ModuleChip chip={chipFor(module)} />
      </ChipTray>
      <div className="min-w-0">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-h3">
              <Link
                href={circuitPath(module.cpu, module.circuitId)}
                className="rounded-chip underline decoration-graphite/40 underline-offset-4 hover:decoration-current"
              >
                {title}
              </Link>
            </h3>
            <p className="mt-1 max-w-measure text-graphite">
              {functionName(module.function)}. {pinSummary(module)},{" "}
              {gateWords(module)}.
            </p>
          </div>
          {/* On a phone the chip rides beside the title instead of taking a row of its own. */}
          <span className="shrink-0 [--chip-scale:8px] sm:hidden">
            <ModuleChip chip={chipFor(module)} />
          </span>
        </div>
        <FactList className="mt-4">
          <Fact label="Processor">
            <span>
              {module.cpuName}, processor #{module.cpuIndex}
            </span>
            <HexValue
              value={module.cpu}
              label={`processor address of ${title}`}
              href={explorer.addressUrl(module.cpu)}
            />
          </Fact>
          <Fact label="Circuit id">
            <span className="font-mono">#{module.circuitId}</span>
          </Fact>
          {module.author ? (
            <>
              <Fact label="Author">
                <HexValue
                  value={module.author.address}
                  label={`author address of ${title}`}
                  href={explorer.addressUrl(module.author.address)}
                  className="whitespace-nowrap"
                />
              </Fact>
              <Fact label="Taped out in">
                <HexValue
                  value={module.author.tapeoutTx}
                  label={`tapeout transaction of ${title}`}
                  href={explorer.txUrl(module.author.tapeoutTx)}
                  className="whitespace-nowrap"
                />
              </Fact>
            </>
          ) : (
            <Fact label="Current owner">
              <HexValue
                value={module.currentOwner}
                label={`current owner address of ${title}`}
                href={explorer.addressUrl(module.currentOwner)}
                className="whitespace-nowrap"
              />
            </Fact>
          )}
          {module.refs.length > 0 ? (
            <Fact label="Uses">
              {module.refs.map((ref) => {
                const child = byKey.get(circuitKey(ref.cpu, ref.circuitId));
                return (
                  <TextLink
                    key={circuitKey(ref.cpu, ref.circuitId)}
                    href={circuitPath(ref.cpu, ref.circuitId)}
                  >
                    {child
                      ? curatedModuleLabel(child)
                      : `Circuit #${ref.circuitId} on ${truncateMiddle(ref.cpu)}`}
                  </TextLink>
                );
              })}
              <span className="text-graphite">through REF</span>
            </Fact>
          ) : null}
        </FactList>
      </div>
    </article>
  );
}
