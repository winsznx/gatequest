import { type Address, type Hex, X_LAYER } from "@gatequest/tapeout";
import { type ReactElement, type ReactNode, useId } from "react";
import { formatBlock, formatLatency } from "@/components/machine/format";
import { circuitPath } from "@/components/modules/circuit-target";
import { ButtonLink } from "@/components/ui/button-link";
import { cx } from "@/components/ui/class-names";
import { HexValue } from "@/components/ui/hex-value";
import { IconExternal } from "@/components/ui/icons";
import { ValuePill } from "@/components/ui/value-pill";
import {
  currentChainRead,
  type MachineState,
  packedInputs,
} from "@/lib/machine-state";
import { failoverNote, rpcHost } from "@/lib/rpc-host";
import {
  type BenchModule,
  type ModuleOrigin,
  moduleTitle,
} from "./bench-modules";
import { plural } from "./format";

function Row({
  term,
  children,
}: {
  term: string;
  children: ReactNode;
}): ReactElement {
  return (
    <>
      <dt className="text-graphite">{term}</dt>
      <dd className="min-w-0 text-ink">{children}</dd>
    </>
  );
}

function ExternalLink({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}): ReactElement {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 rounded-chip underline decoration-graphite/50 underline-offset-2 hover:decoration-current"
    >
      {children}
      <IconExternal size={12} className="shrink-0 text-graphite" />
      <span className="sr-only">
        {" "}
        (opens {X_LAYER.explorer.name} in a new tab)
      </span>
    </a>
  );
}

function BlockLink({ block }: { block: bigint | number }): ReactElement {
  return (
    <ExternalLink href={X_LAYER.explorer.blockUrl(block)}>
      <span className="font-mono">{formatBlock(BigInt(block))}</span>
    </ExternalLink>
  );
}

function AddressValue({
  address,
  label,
}: {
  address: Address;
  label: string;
}): ReactElement {
  return (
    <HexValue
      value={address}
      label={label}
      href={X_LAYER.explorer.addressUrl(address)}
      size="sm"
    />
  );
}

function TapeoutLink({ tx, block }: { tx: Hex; block: number }): ReactElement {
  return (
    <span className="block text-graphite">
      in block{" "}
      <span className="font-mono text-ink">{formatBlock(BigInt(block))}</span>,{" "}
      <ExternalLink href={X_LAYER.explorer.txUrl(tx)}>
        tapeout transaction
      </ExternalLink>
    </span>
  );
}

function sameAddress(a: Address, b: Address): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** Credit goes to the TapedOut author where it was located, otherwise to the current owner. */
function CreditRows({ origin }: { origin: ModuleOrigin }): ReactElement {
  if (origin.kind === "linked") {
    return (
      <Row term="Current owner">
        <AddressValue address={origin.owner} label="current owner address" />
      </Row>
    );
  }
  const { author, currentOwner } = origin.module;
  if (author === null) {
    return (
      <Row term="Current owner">
        <AddressValue address={currentOwner} label="current owner address" />
      </Row>
    );
  }
  return (
    <>
      <Row term="Taped out by">
        <AddressValue address={author.address} label="author address" />
        <TapeoutLink tx={author.tapeoutTx} block={author.tapeoutBlock} />
      </Row>
      {sameAddress(author.address, currentOwner) ? null : (
        <Row term="Owned now by">
          <AddressValue address={currentOwner} label="current owner address" />
        </Row>
      )}
    </>
  );
}

/** What X Layer said about the inputs on screen, and which endpoint said it. */
function ChainAnswer({ state }: { state: MachineState }): ReactElement {
  const read = currentChainRead(state);
  const inputs = <span className="font-mono">{packedInputs(state)}</span>;
  switch (read.status) {
    case "done": {
      const { evaluation } = read;
      const failover = failoverNote(evaluation.rpcUrl);
      return (
        <span>
          <span className="mr-1.5 inline-flex gap-1 align-[-0.3em]">
            {evaluation.outputs.map((bit, position) => {
              const label =
                state.outputs[position]?.label ?? `Output ${position + 1}`;
              return (
                <ValuePill
                  key={`${position}:${label}`}
                  value={bit}
                  label={label}
                  size="sm"
                />
              );
            })}
          </span>
          from <span className="font-mono">{rpcHost(evaluation.rpcUrl)}</span>
          {failover ? ` ${failover}` : null} at block{" "}
          <BlockLink block={evaluation.blockNumber} />
          {read.elapsedMs === undefined ? null : (
            <>
              , answered in{" "}
              <span className="font-mono">{formatLatency(read.elapsedMs)}</span>
            </>
          )}
          , eth_call{" "}
          <span className="font-mono">
            {formatLatency(evaluation.latencyMs)}
          </span>
        </span>
      );
    }
    case "pending":
      return (
        <span className="text-caution-ink">
          Waiting for an answer for inputs {inputs}
        </span>
      );
    case "error":
      return (
        <span className="text-fault-ink">
          No answer for inputs {inputs}. The machine's X Layer readout says why.
        </span>
      );
    case "idle":
      return (
        <span className="text-graphite">
          Not checked for inputs {inputs} yet
        </span>
      );
  }
}

function OriginBadge({ origin }: { origin: ModuleOrigin }): ReactElement {
  return origin.kind === "linked" ? (
    <span className="mt-1 inline-flex rounded-chip border border-caution-ink/55 bg-caution/10 px-1.5 text-meta-sm font-medium text-caution-ink">
      Unverified circuit
    </span>
  ) : (
    <span className="mt-1 inline-flex rounded-chip border border-rule px-1.5 text-meta-sm text-graphite">
      Curated
    </span>
  );
}

interface ModuleDetailsProps {
  /** The installed module, or null while the bay is empty. */
  entry: BenchModule | null;
  state: MachineState;
  className?: string;
}

/** Who published the installed module, where it lives on X Layer, and who answered for it. */
export function ModuleDetails({
  entry,
  state,
  className,
}: ModuleDetailsProps): ReactElement {
  const titleId = useId();

  if (entry === null) {
    return (
      <section
        aria-labelledby={titleId}
        className={cx(
          "rounded-panel border border-dashed border-rule p-4",
          className,
        )}
      >
        <h2 id={titleId} className="text-h3 text-ink">
          Nothing in the logic bay
        </h2>
        <p className="mt-1 max-w-measure text-meta text-graphite">
          Install a module to see who published it, the processor it runs on,
          and which X Layer endpoint answered for it.
        </p>
      </section>
    );
  }

  const title = moduleTitle(entry);
  const { origin, module } = entry;
  return (
    <section
      aria-labelledby={titleId}
      className={cx("rounded-panel border border-rule bg-paper p-4", className)}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h2 id={titleId} className="text-h3 text-ink">
            {title}
          </h2>
          <OriginBadge origin={origin} />
        </div>
        <ButtonLink href={circuitPath(module.cpu, module.circuitId)} size="sm">
          Open module page<span className="sr-only"> for {title}</span>
        </ButtonLink>
      </div>
      <dl className="mt-4 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-meta">
        <CreditRows origin={origin} />
        <Row term="Processor">
          {origin.kind === "curated" ? (
            <span className="block">
              {origin.module.cpuName}, TapeOut processor{" "}
              <span className="font-mono">{origin.module.cpuIndex}</span>
            </span>
          ) : (
            <span className="block">Registered with TapeOut</span>
          )}
          <AddressValue address={module.cpu} label="processor address" />
        </Row>
        <Row term="Circuit">
          <span className="font-mono">#{module.circuitId}</span>,{" "}
          {plural(
            origin.kind === "curated"
              ? origin.module.gateCount
              : origin.info.gateCount,
            "gate",
          )}
        </Row>
        <Row term="Truth table">
          {origin.kind === "curated" ? (
            <>
              Cached from X Layer at block{" "}
              <BlockLink block={origin.module.pinnedAtBlock} /> on{" "}
              {origin.module.pinnedOn}
            </>
          ) : (
            <>Worked out in this browser from its netlist, read from X Layer</>
          )}
        </Row>
        <Row term="X Layer answer">
          <ChainAnswer state={state} />
        </Row>
      </dl>
    </section>
  );
}
