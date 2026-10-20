import type { CuratedModule } from "@gatequest/content";
import { X_LAYER } from "@gatequest/tapeout";
import Link from "next/link";
import type { ReactElement } from "react";
import { formatBlock } from "@/components/machine/format";
import { circuitPath } from "@/components/modules/circuit-target";
import { cx } from "@/components/ui/class-names";
import { HexValue } from "@/components/ui/hex-value";
import { curatedModuleLabel } from "@/lib/module-machine";

const LINK =
  "rounded-chip text-signal-hi-ink underline decoration-signal-hi-ink/40 underline-offset-2 hover:decoration-current";

/**
 * Who a published module belongs to, as X Layer records it: the processor's name and
 * address, the circuit id, and the address that taped it out (or, when that log was not
 * located, the address that owns it now). Never a person's name.
 */
export function ModuleCredit({
  module,
  className,
}: {
  module: CuratedModule;
  className?: string;
}): ReactElement {
  return (
    <dl
      className={cx(
        "grid grid-cols-[max-content_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1.5 text-meta",
        className,
      )}
    >
      <dt className="text-graphite">Processor</dt>
      <dd className="min-w-0">
        <span className="text-ink">{module.cpuName}</span>{" "}
        <HexValue
          value={module.cpu}
          label="processor address"
          href={X_LAYER.explorer.addressUrl(module.cpu)}
          size="sm"
        />
      </dd>
      <dt className="text-graphite">Circuit</dt>
      <dd className="min-w-0">
        <span className="font-mono text-ink">#{module.circuitId}</span>{" "}
        <Link
          href={circuitPath(module.cpu, module.circuitId)}
          className={cx(LINK, "ml-1")}
        >
          Open module page
          <span className="sr-only"> for {curatedModuleLabel(module)}</span>
        </Link>
      </dd>
      {module.author ? (
        <>
          <dt className="text-graphite">Taped out by</dt>
          <dd className="min-w-0">
            <HexValue
              value={module.author.address}
              label="author address"
              href={X_LAYER.explorer.addressUrl(module.author.address)}
              size="sm"
            />{" "}
            <span className="text-graphite">at block</span>{" "}
            <a
              href={X_LAYER.explorer.txUrl(module.author.tapeoutTx)}
              target="_blank"
              rel="noreferrer"
              className={cx(LINK, "font-mono")}
            >
              {formatBlock(BigInt(module.author.tapeoutBlock))}
              <span className="sr-only">
                {" "}
                (tape-out transaction, opens in a new tab)
              </span>
            </a>
          </dd>
        </>
      ) : (
        <>
          <dt className="text-graphite">Current owner</dt>
          <dd className="min-w-0">
            <HexValue
              value={module.currentOwner}
              label="owner address"
              href={X_LAYER.explorer.addressUrl(module.currentOwner)}
              size="sm"
            />
          </dd>
        </>
      )}
    </dl>
  );
}
