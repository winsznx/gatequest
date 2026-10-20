"use client";

import {
  type ChainNetwork,
  type CreateProcessorQuote,
  type MintConfirmation,
  type MintQuote,
  type ProcessorConfirmation,
  X_LAYER,
} from "@gatequest/tapeout";
import Link from "next/link";
import type { ReactElement, ReactNode } from "react";
import { ConfirmChecks } from "@/components/publish/confirm-checks";
import { Amount, Fact, Facts } from "@/components/publish/facts";
import {
  Actions,
  type FlowAnnouncer,
  ReviewFrame,
  StepFooter,
  StepHeading,
  TransactionLink,
} from "@/components/publish/flow-steps";
import { placeOf } from "@/components/publish/publish-copy";
import { Button } from "@/components/ui/button";
import { HexValue } from "@/components/ui/hex-value";
import { formatBlock } from "@/lib/machine-state";
import {
  formatGas,
  formatGasPrice,
  formatOkb,
  formatOkbEstimate,
} from "@/lib/okb";
import type { PublishController, PublishState } from "@/lib/use-publish";
import {
  createStatusCopy,
  mintCheckTitle,
  mintStatusCopy,
  processorCheckTitle,
} from "./setup-copy";

const LINK =
  "rounded-chip text-signal-hi-ink underline decoration-signal-hi-ink/40 underline-offset-2 hover:decoration-current";

type CreateController = PublishController<
  CreateProcessorQuote,
  ProcessorConfirmation
>;
type MintController = PublishController<MintQuote, MintConfirmation>;

function Address({
  value,
  label,
  onXLayer,
}: {
  value: `0x${string}`;
  label: string;
  onXLayer: boolean;
}): ReactElement {
  return (
    <HexValue
      value={value}
      label={label}
      size="sm"
      {...(onXLayer ? { href: X_LAYER.explorer.addressUrl(value) } : {})}
    />
  );
}

/** Cost lines every quote shares: the exact value, the gas estimate and the total estimate. */
function CostFacts({
  term,
  value,
  gasLimit,
  gasPrice,
  maxCostWei,
}: {
  term: string;
  value: bigint | null;
  gasLimit: bigint | null;
  gasPrice: bigint;
  maxCostWei: bigint | null;
}): ReactElement {
  return (
    <>
      <Facts>
        {value === null ? null : (
          <Fact term={term}>
            <Amount>{formatOkb(value)}</Amount>{" "}
            <span className="text-graphite">exactly</span>
          </Fact>
        )}
        {gasLimit === null ? null : (
          <Fact term="Gas">
            <Amount>about {formatOkbEstimate(gasLimit * gasPrice)}</Amount>{" "}
            <span className="text-graphite">
              an estimate: up to {formatGas(gasLimit)} gas (the estimate plus
              20%) at {formatGasPrice(gasPrice)}
            </span>
          </Fact>
        )}
        {maxCostWei === null ? null : (
          <Fact term="In all">
            <Amount>about {formatOkbEstimate(maxCostWei)}</Amount>
          </Fact>
        )}
      </Facts>
      {gasLimit === null ? null : (
        <p className="text-meta text-graphite">
          Your wallet chooses the gas price it pays, so the gas it charges can
          differ from this estimate.
        </p>
      )}
    </>
  );
}

/** "Quote ready: 0.0066 OKB deploy fee plus about 0.0000178 OKB gas. Review it, then …" */
function readyLine(
  what: string,
  value: bigint | null,
  gas: bigint | null,
  then: string,
  blockers: readonly string[],
): string {
  if (value === null) {
    return `This can't go ahead yet: ${blockers[0] ?? "the quote is not ready"}`;
  }
  const gasWords =
    gas === null ? "" : ` plus about ${formatOkbEstimate(gas)} gas`;
  return `Quote ready: ${formatOkb(value)} ${what}${gasWords}. Review it, then ${then}.`;
}

export const CREATE_ANNOUNCER: FlowAnnouncer<
  CreateProcessorQuote,
  ProcessorConfirmation
> = {
  quote: (quote) =>
    readyLine(
      "deploy fee",
      quote.ready ? quote.deployFee : null,
      quote.gasLimit === null ? null : quote.gasLimit * quote.gasPrice,
      "create the processor",
      quote.blockers,
    ),
  result: (state) => {
    const copy = createStatusCopy(
      state.confirmation,
      state.quote.deployFee ?? 0n,
    );
    return `${copy.title}. ${copy.body}`;
  },
};

export const MINT_ANNOUNCER: FlowAnnouncer<MintQuote, MintConfirmation> = {
  quote: (quote) =>
    readyLine(
      "mint payment",
      quote.ready ? quote.value : null,
      quote.gasLimit === null ? null : quote.gasLimit * quote.gasPrice,
      "mint",
      quote.blockers,
    ),
  result: (state) => {
    const copy = mintStatusCopy(state.confirmation, state.quote.value ?? 0n);
    return `${copy.title}. ${copy.body}`;
  },
};

export function CreateReview({
  publish,
  network,
  cancel,
}: {
  publish: CreateController;
  /** Where the quote reads from, named while it does. */
  network: ChainNetwork;
  cancel: ReactNode;
}): ReactElement {
  return (
    <ReviewFrame
      state={publish.state}
      publish={publish}
      cancel={cancel}
      words={{
        title: "Review before you create it",
        verb: "Create processor",
        notDone: "Not created",
        checking: `Checking ${placeOf(network)}: TapeOut's contracts, the deploy fee, your account and a dry run of createCPU`,
        blocked: "This can't go ahead yet",
        approveTo: "go ahead",
      }}
    >
      {(quote) => {
        const onXLayer = quote.network === "x-layer";
        return (
          <div className="space-y-5">
            <Facts>
              <Fact term="Name">{quote.terms.name}</Fact>
              <Fact term="Symbol">{quote.terms.symbol}</Fact>
              <Fact term="Story">{quote.terms.story}</Fact>
              <Fact term="Supply">
                {formatGas(quote.terms.supplyCap)} transistors
              </Fact>
              <Fact term="Mint price">
                <Amount>{formatOkb(quote.terms.mintPrice)}</Amount>, so a mint
                costs only TapeOut's protocol fee
              </Fact>
              <Fact term="Sent to">
                the TapeOut factory{" "}
                <Address
                  value={quote.factory}
                  label="factory address"
                  onXLayer={onXLayer}
                />
              </Fact>
              <Fact term="Signed by">
                <HexValue value={quote.from} label="your account" size="sm" />
              </Fact>
              {quote.predicted ? (
                <Fact term="New processor">
                  <Address
                    value={quote.predicted.circuits}
                    label="predicted processor address"
                    onXLayer={false}
                  />{" "}
                  <span className="text-graphite">
                    from the dry run. It can differ if someone else creates a
                    processor first.
                  </span>
                </Fact>
              ) : null}
            </Facts>
            <CostFacts
              term="Deploy fee"
              value={quote.deployFee}
              gasLimit={quote.gasLimit}
              gasPrice={quote.gasPrice}
              maxCostWei={quote.maxCostWei}
            />
            <ul className="list-disc space-y-1.5 pl-5 text-meta text-graphite">
              <li>
                Your wallet becomes the processor's creator. A processor can't
                be deleted once it is created.
              </li>
              <li>
                TapeOut's owners can upgrade the contracts that run every
                processor, so the code behind this one could change later, as
                the{" "}
                <Link href="/proof#contracts" className={LINK}>
                  proof page
                </Link>{" "}
                explains.
              </li>
            </ul>
          </div>
        );
      }}
    </ReviewFrame>
  );
}

export function MintReview({
  publish,
  network,
  cancel,
}: {
  publish: MintController;
  /** Where the quote reads from, named while it does. */
  network: ChainNetwork;
  cancel: ReactNode;
}): ReactElement {
  return (
    <ReviewFrame
      state={publish.state}
      publish={publish}
      cancel={cancel}
      words={{
        title: "Review before you mint",
        verb: "Mint 1 NAND",
        notDone: "Not minted",
        checking: `Checking ${placeOf(network)}: TapeOut's contracts, the transistors contract, the mint price and a dry run of the mint`,
        blocked: "This can't go ahead yet",
        approveTo: "go ahead",
      }}
    >
      {(quote) => (
        <div className="space-y-5">
          <Facts>
            <Fact term="Mints">1 NAND transistor</Fact>
            <Fact term="On">
              {quote.cpuName ?? "the processor"}{" "}
              <Address
                value={quote.transistors}
                label="transistors contract address"
                onXLayer={quote.network === "x-layer"}
              />
            </Fact>
            {quote.minted !== null && quote.supplyCap !== null ? (
              <Fact term="Minted so far">
                {formatGas(quote.minted)} of {formatGas(quote.supplyCap)}
              </Fact>
            ) : null}
            <Fact term="Signed by">
              <HexValue value={quote.from} label="your account" size="sm" />
            </Fact>
          </Facts>
          <CostFacts
            term="Mint payment"
            value={quote.value}
            gasLimit={quote.gasLimit}
            gasPrice={quote.gasPrice}
            maxCostWei={quote.maxCostWei}
          />
        </div>
      )}
    </ReviewFrame>
  );
}

/** A finished confirmation's heading, summary, facts, checks and next actions. */
function ResultFrame({
  copy,
  facts,
  checks,
  actions,
}: {
  copy: ReturnType<typeof createStatusCopy>;
  facts: ReactNode;
  checks: ReactNode;
  actions: ReactNode;
}): ReactElement {
  return (
    <>
      <StepHeading tone={copy.tone}>{copy.title}</StepHeading>
      <p className="max-w-measure text-graphite">{copy.body}</p>
      <Facts>{facts}</Facts>
      {checks}
      <StepFooter>
        <Actions>{actions}</Actions>
      </StepFooter>
    </>
  );
}

/** Block and cost of a mined transaction, as every result lists them. */
function MinedFacts({
  confirmation,
}: {
  confirmation:
    | { status: "PENDING" }
    | { status: string; blockNumber: bigint; feePaidWei: bigint | null };
}): ReactElement | null {
  if (!("blockNumber" in confirmation)) return null;
  return (
    <>
      <Fact term="Block">
        <span className="font-mono">
          {formatBlock(confirmation.blockNumber)}
        </span>
      </Fact>
      {confirmation.feePaidWei === null ? null : (
        <Fact term="Paid">
          <Amount>{formatOkb(confirmation.feePaidWei)}</Amount>
        </Fact>
      )}
    </>
  );
}

export function CreateResult({
  state,
  publish,
}: {
  state: Extract<
    PublishState<CreateProcessorQuote, ProcessorConfirmation>,
    { status: "done" }
  >;
  publish: CreateController;
}): ReactElement {
  const { confirmation, quote } = state;
  const network = confirmation.network;
  const onXLayer = network === "x-layer";
  const created =
    confirmation.status === "PROCESSOR_VERIFIED" ||
    confirmation.status === "PROCESSOR_UNVERIFIED"
      ? confirmation
      : null;
  const { wallet } = state.session;
  return (
    <ResultFrame
      copy={createStatusCopy(confirmation, quote.deployFee ?? 0n)}
      facts={
        <>
          {created ? (
            <>
              <Fact term="Processor">
                <Address
                  value={created.circuits}
                  label="processor address"
                  onXLayer={onXLayer}
                />
              </Fact>
              <Fact term="Transistors">
                <Address
                  value={created.transistors}
                  label="transistors contract address"
                  onXLayer={onXLayer}
                />
              </Fact>
              <Fact term="Creator">
                <HexValue value={created.creator} label="creator" size="sm" />
              </Fact>
            </>
          ) : null}
          <Fact term="Transaction">
            <TransactionLink hash={confirmation.txHash} network={network} />
          </Fact>
          <MinedFacts confirmation={confirmation} />
          {created?.creditedWei ? (
            <Fact term="Credited back">
              <Amount>{formatOkb(created.creditedWei)}</Amount>{" "}
              <span className="text-graphite">
                on the factory, which its withdraw function pays out
              </span>
            </Fact>
          ) : null}
        </>
      }
      checks={
        created ? (
          <ConfirmChecks
            checks={created.checks}
            titleOf={processorCheckTitle}
          />
        ) : null
      }
      actions={
        <>
          {confirmation.status === "PROCESSOR_FAILED" ? (
            <Button
              variant="primary"
              onClick={() => publish.start(state.flow, wallet ?? undefined)}
            >
              Quote again
            </Button>
          ) : null}
          {confirmation.status === "PENDING" ||
          confirmation.status === "PROCESSOR_UNVERIFIED" ||
          confirmation.status === "PROCESSOR_FAILED" ? (
            <Button
              variant={
                confirmation.status === "PROCESSOR_FAILED"
                  ? "secondary"
                  : "primary"
              }
              onClick={publish.checkAgain}
            >
              Check again
            </Button>
          ) : null}
        </>
      }
    />
  );
}

export function MintResult({
  state,
  publish,
}: {
  state: Extract<PublishState<MintQuote, MintConfirmation>, { status: "done" }>;
  publish: MintController;
}): ReactElement {
  const { confirmation, quote } = state;
  const minted =
    confirmation.status === "MINT_VERIFIED" ||
    confirmation.status === "MINT_UNVERIFIED"
      ? confirmation
      : null;
  const { wallet } = state.session;
  return (
    <ResultFrame
      copy={mintStatusCopy(confirmation, quote.value ?? 0n)}
      facts={
        <>
          {minted?.balance === null || minted === null ? null : (
            <Fact term="NAND you hold">
              <span className="font-mono">{String(minted.balance)}</span>
            </Fact>
          )}
          <Fact term="Transaction">
            <TransactionLink
              hash={confirmation.txHash}
              network={confirmation.network}
            />
          </Fact>
          <MinedFacts confirmation={confirmation} />
        </>
      }
      checks={
        minted ? (
          <ConfirmChecks checks={minted.checks} titleOf={mintCheckTitle} />
        ) : null
      }
      actions={
        <>
          {confirmation.status === "MINT_FAILED" ? (
            <Button
              variant="primary"
              onClick={() => publish.start(state.flow, wallet ?? undefined)}
            >
              Quote again
            </Button>
          ) : null}
          {confirmation.status === "PENDING" ||
          confirmation.status === "MINT_UNVERIFIED" ||
          confirmation.status === "MINT_FAILED" ? (
            <Button
              variant={
                confirmation.status === "MINT_FAILED" ? "secondary" : "primary"
              }
              onClick={publish.checkAgain}
            >
              Check again
            </Button>
          ) : null}
        </>
      }
    />
  );
}
