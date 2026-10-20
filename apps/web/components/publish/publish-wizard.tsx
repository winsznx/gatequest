"use client";

import type {
  ChainNetwork,
  TapeoutConfirmation,
  TapeoutQuote,
} from "@gatequest/tapeout";
import type { ReactElement } from "react";
import { circuitPath } from "@/components/modules/circuit-target";
import { Button } from "@/components/ui/button";
import { ButtonLink } from "@/components/ui/button-link";
import { truncateMiddle } from "@/components/ui/format-hex";
import { ModalDialog } from "@/components/ui/modal-dialog";
import { formatBlock } from "@/lib/machine-state";
import { formatOkb, formatOkbEstimate } from "@/lib/okb";
import type { PublishController, PublishState } from "@/lib/use-publish";
import { ConfirmChecks } from "./confirm-checks";
import { Amount, Fact, Facts } from "./facts";
import {
  Actions,
  type FlowAnnouncer,
  FlowSteps,
  quoteOf,
  ReviewFrame,
  StepFooter,
  StepHeading,
  TransactionLink,
  walletNameOf,
} from "./flow-steps";
import { checkTitle, placeOf, statusCopy } from "./publish-copy";
import { PublishReview } from "./publish-review";
import { burnedTransistors } from "./quote-summary";

type TapeoutState = PublishState<TapeoutQuote, TapeoutConfirmation>;
type TapeoutPublish = PublishController<TapeoutQuote, TapeoutConfirmation>;
type DoneState = Extract<TapeoutState, { status: "done" }>;

/** Where a circuit lives, as a sentence names it: "GateQuest's processor", "processor 0x839b…574e". */
export function processorPhrase(
  processorName: string | null,
  quote: TapeoutQuote | null,
): string {
  if (processorName !== null) return `${processorName}'s processor`;
  return quote ? `processor ${truncateMiddle(quote.cpu)}` : "the processor";
}

/** What the wizard's status line says about a tape-out's quote and result. */
function tapeoutAnnouncer(
  processor: (quote: TapeoutQuote) => string,
): FlowAnnouncer<TapeoutQuote, TapeoutConfirmation> {
  return {
    quote(quote) {
      if (!quote.ready || quote.fee === null) {
        return `This can't be published yet: ${quote.blockers[0] ?? "the quote is not ready"}`;
      }
      const gas =
        quote.gasLimit === null
          ? ""
          : ` plus about ${formatOkbEstimate(quote.gasLimit * quote.gasPrice)} gas`;
      return `Quote ready: ${formatOkb(quote.fee)} publishing fee${gas}. Review it, then publish.`;
    },
    result(state) {
      const copy = statusCopy(state.confirmation, {
        processor: processor(state.quote),
        fee: state.quote.fee ?? 0n,
      });
      return `${copy.title}. ${copy.body}`;
    },
  };
}

export interface PublishWizardProps {
  publish: TapeoutPublish;
  /** The network this build publishes through; a local fork is named from the first step on. */
  network: ChainNetwork;
  /** What the review calls the target processor, or null to name it by address. */
  processorName: string | null;
  /** Hides the wizard. The publish goes on, and the panel that opened it shows where it is. */
  onClose: () => void;
  /** Switches the machine to the circuit just published; offered after a verified publish on X Layer. */
  onRun: (() => void) | null;
}

/**
 * Publishing a parent circuit in four steps: choose a wallet, review the quote, wait while X
 * Layer includes the transaction, and read the result. Focus moves to a step's heading when the
 * step changes; within a step, the control that started an action keeps it while it runs.
 */
export function PublishWizard({
  publish,
  network,
  processorName,
  onClose,
  onRun,
}: PublishWizardProps): ReactElement | null {
  if (publish.state.status === "idle") return null;
  const processorOf = (quote: TapeoutQuote | null): string =>
    processorPhrase(processorName, quote);

  return (
    <ModalDialog title="Publish this parent circuit" onClose={onClose}>
      <FlowSteps
        publish={publish}
        network={network}
        what="the tape-out"
        onCancel={onClose}
        announcer={tapeoutAnnouncer(processorOf)}
        review={(cancel) => (
          <ReviewFrame
            state={publish.state}
            publish={publish}
            cancel={cancel}
            words={{
              title: "Review before you publish",
              verb: "Publish parent circuit",
              notDone: "Not published",
              checking: (
                <>
                  Checking {placeOf(network)}: TapeOut's contracts, the fee,
                  your account and a dry run of this tape{"‑"}out
                </>
              ),
              blocked: "This can't be published yet",
              approveTo: "publish",
            }}
          >
            {(quote) => (
              <PublishReview
                quote={quote}
                processorName={processorName}
                signer={{ walletName: walletNameOf(publish.state) }}
              />
            )}
          </ReviewFrame>
        )}
        result={(state) => (
          <ResultStep
            state={state}
            processor={processorOf(quoteOf(state))}
            publish={publish}
            onClose={onClose}
            onRun={onRun}
          />
        )}
      />
    </ModalDialog>
  );
}

function ResultStep({
  state,
  processor,
  publish,
  onClose,
  onRun,
}: {
  state: DoneState;
  processor: string;
  publish: TapeoutPublish;
  onClose: () => void;
  onRun: (() => void) | null;
}): ReactElement {
  const { confirmation, quote } = state;
  const copy = statusCopy(confirmation, { processor, fee: quote.fee ?? 0n });
  const network = confirmation.network;
  const published =
    confirmation.status === "PUBLISHED_VERIFIED" ||
    confirmation.status === "PUBLISHED_STORED" ||
    confirmation.status === "PUBLISHED_UNVERIFIED"
      ? confirmation
      : null;
  const canRun =
    confirmation.status === "PUBLISHED_VERIFIED" && network === "x-layer";
  // Checking again re-reads everything, so it can clear a read that failed, and it costs nothing.
  const recheck =
    confirmation.status === "PENDING" ||
    confirmation.status === "PUBLISHED_UNVERIFIED" ||
    confirmation.status === "PUBLISH_FAILED";
  const burned = published ? burnedTransistors(quote) : null;
  const { wallet } = state.session;

  return (
    <>
      <StepHeading tone={copy.tone}>{copy.title}</StepHeading>
      <p className="max-w-measure text-graphite">{copy.body}</p>
      <Facts>
        {published ? (
          <Fact term="Circuit">
            <span className="font-mono">#{String(published.circuitId)}</span>{" "}
            <span className="text-graphite">on {processor}</span>
          </Fact>
        ) : null}
        <Fact term="Transaction">
          <TransactionLink hash={confirmation.txHash} network={network} />
        </Fact>
        {confirmation.status === "PENDING" ? null : (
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
        )}
        {burned === null ? null : (
          <Fact term="Transistors">{burned} burned from your wallet</Fact>
        )}
      </Facts>
      {published ? (
        <section className="space-y-2">
          <h4 className="font-medium text-ink">What GateQuest checked</h4>
          <ConfirmChecks
            checks={published.checks}
            titleOf={(id) => checkTitle(id, network)}
          />
        </section>
      ) : null}
      {published && network === "local-fork" ? (
        <p className="text-meta text-graphite">
          This circuit exists only on the local fork, so it can't run on X
          Layer.
        </p>
      ) : null}
      <StepFooter>
        <Actions>
          {canRun && onRun ? (
            <Button variant="primary" onClick={onRun}>
              Run on X Layer
            </Button>
          ) : null}
          {confirmation.status === "PUBLISH_FAILED" ? (
            <Button
              variant="primary"
              onClick={() => publish.start(state.flow, wallet ?? undefined)}
            >
              Quote again
            </Button>
          ) : null}
          {recheck ? (
            <Button
              variant={
                confirmation.status === "PUBLISH_FAILED"
                  ? "secondary"
                  : "primary"
              }
              onClick={publish.checkAgain}
            >
              Check again
            </Button>
          ) : null}
          {published && network === "x-layer" ? (
            <ButtonLink href={circuitPath(quote.cpu, published.circuitId)}>
              Open circuit #{String(published.circuitId)}
            </ButtonLink>
          ) : null}
          <Button variant="quiet" onClick={onClose}>
            Close
          </Button>
        </Actions>
      </StepFooter>
    </>
  );
}
