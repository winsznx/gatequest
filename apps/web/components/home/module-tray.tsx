import { type ReactElement, type ReactNode, useId } from "react";
import { shortAddress } from "@/components/machine/format";
import { ModuleChip } from "@/components/machine/module-chip";
import { cx } from "@/components/ui/class-names";
import { Notice } from "@/components/ui/notice";
import type { GateFit } from "@/lib/module-machine";
import type { BenchModule } from "./bench-modules";

interface TrayChipProps {
  entry: BenchModule;
  installed: boolean;
  onInstall: (id: string | null) => void;
}

/**
 * One chip in the tray. Installing lifts it into the logic bay, so its place in the tray
 * shows an empty outline, and pressing that outline takes the chip back out.
 */
export function TrayChip({
  entry,
  installed,
  onInstall,
}: TrayChipProps): ReactElement {
  return (
    <button
      type="button"
      aria-label={`${installed ? "Remove" : "Install"} ${entry.module.label}`}
      onClick={() => onInstall(installed ? null : entry.id)}
      className={cx(
        "flex w-full min-w-0 cursor-pointer flex-col items-center gap-1.5 rounded-control border border-transparent px-1 pt-2 pb-1 sm:pt-2.5 sm:pb-1.5",
        "transition-[translate,box-shadow,border-color] duration-150",
        installed
          ? "hover:border-rule"
          : "hover:-translate-y-0.5 hover:border-rule hover:bg-paper hover:shadow-lift",
      )}
    >
      <span className="relative inline-flex max-w-full">
        <span className={cx("inline-flex", installed && "invisible")}>
          <ModuleChip chip={entry.chip} />
        </span>
        {installed ? (
          <span className="absolute inset-0 flex items-center justify-center rounded-chip border border-dashed border-graphite/70 px-1 text-center text-meta-sm leading-tight text-ink">
            In the logic bay
          </span>
        ) : null}
      </span>
      <span className="w-full truncate text-center text-meta-sm text-graphite">
        {entry.processorName ?? shortAddress(entry.chip.cpu)}
      </span>
    </button>
  );
}

interface ModuleTrayProps {
  modules: readonly BenchModule[];
  installedId: string | null;
  onInstall: (id: string | null) => void;
  /** What a link added or asked for, shown under the tray. */
  linkSlot: ReactNode;
  /** How the installed module drives the gate; null while the bay is empty. */
  fit: GateFit | null;
  className?: string;
}

/** The parts bin: published modules that fit the loading gate, one press to install. */
export function ModuleTray({
  modules,
  installedId,
  onInstall,
  linkSlot,
  fit,
  className,
}: ModuleTrayProps): ReactElement {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className={cx("min-w-0", className)}>
      <h2 id={titleId} className="text-h3 text-ink">
        Modules on X Layer
      </h2>
      <p className="mt-0.5 text-meta text-graphite">
        Circuits other people published.
      </p>
      <ul className="@container mt-2 grid grid-cols-3 gap-1.5 rounded-panel border border-rule bg-tray p-1.5 [--chip-scale:clamp(8px,2.75cqi,13px)] sm:mt-3">
        {modules.map((entry) => (
          <li key={entry.id} className="flex min-w-0">
            <TrayChip
              entry={entry}
              installed={entry.id === installedId}
              onInstall={onInstall}
            />
          </li>
        ))}
      </ul>
      {linkSlot}
      {fit ? (
        <Notice
          tone={fit.matches ? "pass" : "info"}
          title={fit.sentence}
          className="mt-3"
        />
      ) : null}
    </section>
  );
}
