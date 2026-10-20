import type { CuratedModule } from "@gatequest/content";
import { type Address, type CircuitInfo, X_LAYER } from "@gatequest/tapeout";
import type { ReactElement } from "react";
import { HexValue } from "@/components/ui/hex-value";
import { IconPass } from "@/components/ui/icons";
import { Panel } from "@/components/ui/panel";
import { BlockLink, Pending, Unread } from "./chain-values";
import { Fact, FactList } from "./fact-list";
import { countOf } from "./format";
import { functionName } from "./module-catalog";
import type { ReadStep } from "./use-circuit-reads";

export interface ChainFactsPanelProps {
  cpu: Address;
  circuitId: string;
  registration: ReadStep<boolean>;
  info: ReadStep<CircuitInfo>;
  owner: ReadStep<Address>;
  className?: string;
}

function infoFact(
  info: ReadStep<CircuitInfo>,
  show: (value: CircuitInfo) => string,
): ReactElement {
  if (info.status === "pending") return <Pending>Reading circuitInfo</Pending>;
  if (info.status === "failed") return <Unread>Not read</Unread>;
  return <span>{show(info.value)}</span>;
}

export function ChainFactsPanel({
  cpu,
  circuitId,
  registration,
  info,
  owner,
  className,
}: ChainFactsPanelProps): ReactElement {
  const explorer = X_LAYER.explorer;
  return (
    <Panel
      title="On X Layer"
      description="Read from the TapeOut factory and from the processor itself."
      className={className}
    >
      <FactList>
        <Fact label="Processor">
          <HexValue
            value={cpu}
            label="processor address"
            href={explorer.addressUrl(cpu)}
            className="whitespace-nowrap"
          />
        </Fact>
        <Fact label="Registered">
          {registration.status === "pending" ? (
            <Pending>Asking the TapeOut factory</Pending>
          ) : registration.status === "failed" ? (
            <Unread>Not read: {registration.message}</Unread>
          ) : registration.value ? (
            <span className="inline-flex items-center gap-1 text-pass-ink">
              <IconPass size={14} className="shrink-0" />
              Yes, isCPU returned true
            </span>
          ) : (
            <Unread>No, isCPU returned false</Unread>
          )}
        </Fact>
        <Fact label="Circuit id">
          <span className="font-mono">#{circuitId}</span>
        </Fact>
        <Fact label="Pins">
          {infoFact(
            info,
            (value) =>
              `${countOf(value.nIn, "input")}, ${countOf(value.nOut, "output")}`,
          )}
        </Fact>
        <Fact label="State">
          {infoFact(info, (value) =>
            value.nState === 0
              ? "None, so eval answers it directly"
              : `${countOf(value.nState, "bit")}, so it needs step rather than eval`,
          )}
        </Fact>
        <Fact label="Gates">
          {infoFact(
            info,
            (value) =>
              `${countOf(value.gateCount, "gate")}, flattened through REF by circuitInfo`,
          )}
        </Fact>
        <Fact label="Current owner">
          {owner.status === "pending" ? (
            <Pending>Reading ownerOf</Pending>
          ) : owner.status === "failed" ? (
            <Unread>Not read: {owner.message}</Unread>
          ) : (
            <HexValue
              value={owner.value}
              label="current owner address"
              href={explorer.addressUrl(owner.value)}
              className="whitespace-nowrap"
            />
          )}
        </Fact>
      </FactList>
    </Panel>
  );
}

export interface PinnedRecordPanelProps {
  module: CuratedModule;
  /** Repo path of the raw reads behind the registry. */
  evidence: string;
  className?: string;
}

/** What GateQuest's curated registry recorded about a module. Pinned, never live. */
export function PinnedRecordPanel({
  module,
  evidence,
  className,
}: PinnedRecordPanelProps): ReactElement {
  const explorer = X_LAYER.explorer;
  return (
    <Panel
      title="Pinned record"
      description={
        <>
          From GateQuest's curated registry, read from X Layer at block{" "}
          <BlockLink block={module.pinnedAtBlock} /> on {module.pinnedOn}. The
          raw reads are in <span className="font-mono">{evidence}</span>.
        </>
      }
      className={className}
    >
      <FactList>
        <Fact label="Function">
          <span>{functionName(module.function)}</span>
        </Fact>
        <Fact label="Processor">
          <span>
            {module.cpuName}, processor #{module.cpuIndex} of the factory
          </span>
        </Fact>
        {module.author ? (
          <>
            <Fact label="Author">
              <HexValue
                value={module.author.address}
                label="author address"
                href={explorer.addressUrl(module.author.address)}
                className="whitespace-nowrap"
              />
            </Fact>
            <Fact label="Taped out in">
              <HexValue
                value={module.author.tapeoutTx}
                label="tapeout transaction"
                href={explorer.txUrl(module.author.tapeoutTx)}
                className="whitespace-nowrap"
              />
              <span className="whitespace-nowrap text-graphite">
                at block <BlockLink block={module.author.tapeoutBlock} />
              </span>
            </Fact>
          </>
        ) : (
          <Fact label="Author">
            <span className="text-graphite">
              No TapedOut event was located, so no author is named.
            </span>
          </Fact>
        )}
        <Fact label="Owner then">
          <HexValue
            value={module.currentOwner}
            label="owner when pinned"
            href={explorer.addressUrl(module.currentOwner)}
            className="whitespace-nowrap"
          />
        </Fact>
      </FactList>
    </Panel>
  );
}
