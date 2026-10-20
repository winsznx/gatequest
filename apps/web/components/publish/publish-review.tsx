import { type TapeoutQuote, X_LAYER } from "@gatequest/tapeout";
import Link from "next/link";
import type { ReactElement, ReactNode } from "react";
import { circuitPath } from "@/components/modules/circuit-target";
import { truncateMiddle } from "@/components/ui/format-hex";
import { HexValue } from "@/components/ui/hex-value";
import {
  formatGas,
  formatGasPrice,
  formatOkb,
  formatOkbEstimate,
} from "@/lib/okb";
import { Amount, Fact, Facts } from "./facts";
import { placeOf } from "./publish-copy";
import {
  burnedTransistors,
  netlistFacts,
  type RefChild,
  refChildren,
  timesUsed,
} from "./quote-summary";

const LINK =
  "rounded-chip text-signal-hi-ink underline decoration-signal-hi-ink/40 underline-offset-2 hover:decoration-current";

function Section({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}): ReactElement {
  return (
    <section className="space-y-2">
      <h4 className="font-medium text-ink">{title}</h4>
      {children}
    </section>
  );
}

function ChildLine({
  child,
  explorer,
}: {
  child: RefChild;
  explorer: boolean;
}): ReactElement {
  return (
    <li className="text-meta">
      <Link href={circuitPath(child.cpu, child.id)} className={LINK}>
        {child.name}
      </Link>
      <span className="text-graphite">, used {timesUsed(child.uses)}. </span>
      {child.author ? (
        <span className="text-graphite">
          Taped out by{" "}
          <HexValue
            value={child.author}
            label="author address"
            size="sm"
            {...(explorer
              ? { href: X_LAYER.explorer.addressUrl(child.author) }
              : {})}
          />
        </span>
      ) : (
        <span className="text-graphite">Its author is not pinned.</span>
      )}
    </li>
  );
}

/** "2 REF records, 74 bytes": only the kinds of element the netlist has. */
function contents(quote: TapeoutQuote, byteLength: number): string {
  const { nand, latch, ref } = quote.counts;
  const parts = [
    ref > 0 ? `${ref} REF record${ref === 1 ? "" : "s"}` : null,
    nand > 0 ? `${nand} NAND gate${nand === 1 ? "" : "s"}` : null,
    latch > 0 ? `${latch} LATCH gate${latch === 1 ? "" : "s"}` : null,
  ].filter((part) => part !== null);
  const bytes = `${byteLength} byte${byteLength === 1 ? "" : "s"} of netlist`;
  return parts.length === 0 ? bytes : `${parts.join(", ")}, ${bytes}`;
}

interface PublishReviewProps {
  quote: TapeoutQuote;
  /** GateQuest's pinned name for the processor, or null to show the name the processor reports. */
  processorName: string | null;
  /** The wallet and account that will sign. */
  signer: { walletName: string };
}

/**
 * Everything the user agrees to before their wallet signs, outcome first: what they publish and
 * for how much, whose work it reuses, what it costs, where it goes, and what can't be undone. The
 * netlist's bytes and digest come last, folded away. Every value comes from the quote, which read
 * it from X Layer moments ago. A blocked quote shows only what it read.
 */
export function PublishReview({
  quote,
  processorName,
  signer,
}: PublishReviewProps): ReactElement {
  const children = refChildren(quote);
  const onXLayer = quote.network === "x-layer";
  const place = placeOf(quote.network);
  const gasCost =
    quote.gasLimit === null ? null : quote.gasLimit * quote.gasPrice;
  const burns = burnedTransistors(quote);
  const { held } = quote.transistors;
  // A reported name is free text anyone can copy, so the address beside it is the identity.
  const processor = processorName ?? quote.cpuName;
  const where = processor ?? `processor ${truncateMiddle(quote.cpu)}`;
  const what = quote.counts.ref > 0 ? "parent circuit" : "circuit";
  const byteLength = (quote.bytes.length - 2) / 2;

  return (
    <div className="space-y-6">
      {quote.ready && quote.fee !== null ? (
        <p className="max-w-measure text-ink">
          Publish your board as {what}{" "}
          {quote.predictedCircuitId === null
            ? ""
            : `#${quote.predictedCircuitId} `}
          on {where} for <Amount>{formatOkb(quote.fee)}</Amount>
          {gasCost === null ? null : (
            <>
              {" "}
              plus about <Amount>{formatOkbEstimate(gasCost)}</Amount> gas
            </>
          )}
          {burns === null ? "." : `, and ${burns} from your wallet.`}
        </p>
      ) : null}

      {children.length > 0 ? (
        <Section title="Circuits it reuses">
          <ul className="space-y-1.5">
            {children.map((child) => (
              <ChildLine
                key={`${child.cpu}#${child.id}`}
                child={child}
                explorer={onXLayer}
              />
            ))}
          </ul>
        </Section>
      ) : null}

      {quote.fee === null && gasCost === null && burns === null ? null : (
        <Section title="What it costs">
          <Facts>
            {quote.fee === null ? null : (
              <Fact term="Publishing fee">
                <Amount>{formatOkb(quote.fee)}</Amount>{" "}
                <span className="text-graphite">
                  exactly, the processor's fixed publishing fee
                </span>
              </Fact>
            )}
            {gasCost === null || quote.gasLimit === null ? null : (
              <Fact term="Gas">
                <Amount>about {formatOkbEstimate(gasCost)}</Amount>{" "}
                <span className="text-graphite">
                  an estimate: up to {formatGas(quote.gasLimit)} gas (the
                  estimate plus 20%) at {formatGasPrice(quote.gasPrice)}
                </span>
              </Fact>
            )}
            {burns === null ? null : (
              <Fact term="Transistors">
                Burns {burns} from your wallet on {where}.
                {held === null ? null : (
                  <span className="text-graphite">
                    {" "}
                    You hold {String(held.nand)} NAND
                    {held.latch > 0n || quote.transistors.needed.latch > 0n
                      ? ` and ${held.latch} LATCH`
                      : ""}
                    .
                  </span>
                )}
              </Fact>
            )}
            {quote.maxCostWei === null ? null : (
              <Fact term="In all">
                <Amount>about {formatOkbEstimate(quote.maxCostWei)}</Amount>
                {burns === null ? null : (
                  <span className="text-graphite"> and {burns}</span>
                )}
              </Fact>
            )}
          </Facts>
          {gasCost === null ? null : (
            <p className="text-meta text-graphite">
              Your wallet chooses the gas price it pays, so the gas it charges
              can differ from this estimate.
            </p>
          )}
        </Section>
      )}

      <Section title="Where it goes">
        <Facts>
          <Fact term="Processor">
            {processor ? <span>{processor} </span> : null}
            <HexValue
              value={quote.cpu}
              label="processor address"
              size="sm"
              {...(onXLayer
                ? { href: X_LAYER.explorer.addressUrl(quote.cpu) }
                : {})}
            />
          </Fact>
          {quote.predictedCircuitId === null ? null : (
            <Fact term="Circuit id">
              <span className="font-mono">
                #{String(quote.predictedCircuitId)}
              </span>
              <span className="text-graphite">
                , or higher if someone else publishes first
              </span>
            </Fact>
          )}
          <Fact term="Signed by">
            <HexValue value={quote.from} label="your account" size="sm" />{" "}
            <span className="text-graphite">in {signer.walletName}</span>
          </Fact>
        </Facts>
      </Section>

      <Section title="Before you publish">
        <ul className="list-disc space-y-1.5 pl-5 text-meta text-graphite marker:text-graphite">
          <li>
            Once published, the circuit is public on {place}, and it can't be
            deleted or edited.
          </li>
          <li>
            TapeOut's owners can upgrade the contracts that run every circuit,
            so the code behind this one could change later, as the{" "}
            <Link href="/proof#contracts" className={LINK}>
              proof page
            </Link>{" "}
            explains.
          </li>
        </ul>
      </Section>

      <details className="group">
        <summary className="cursor-pointer rounded-chip text-meta font-medium text-ink max-sm:flex max-sm:min-h-11 max-sm:items-center">
          Technical details
        </summary>
        <div className="mt-2 space-y-2">
          <p className="text-meta text-graphite">
            {contents(quote, byteLength)}.
          </p>
          <TechnicalFacts quote={quote} />
        </div>
      </details>
    </div>
  );
}

function TechnicalFacts({ quote }: { quote: TapeoutQuote }): ReactElement {
  const facts = netlistFacts(quote);
  return (
    <Facts>
      <Fact term="Netlist bytes">
        <HexValue
          value={facts.bytes}
          label="netlist bytes"
          head={8}
          tail={6}
          size="sm"
        />
      </Fact>
      <Fact term="Digest (keccak256)">
        <HexValue
          value={facts.digest}
          label="netlist digest"
          head={8}
          tail={6}
          size="sm"
        />
      </Fact>
    </Facts>
  );
}
