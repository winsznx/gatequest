"use client";

import { type ChainNetwork, type Hex, X_LAYER } from "@gatequest/tapeout";
import {
  createContext,
  Fragment,
  type ReactElement,
  type ReactNode,
  use,
} from "react";
import { Button } from "@/components/ui/button";
import { cx } from "@/components/ui/class-names";
import { HexValue } from "@/components/ui/hex-value";
import {
  IconCaution,
  IconFault,
  IconInfo,
  IconPass,
  type IconProps,
  IconSpinner,
} from "@/components/ui/icons";
import { Notice, type NoticeTone } from "@/components/ui/notice";
import {
  canStartOver,
  type PublishController,
  type PublishFailure,
  type PublishState,
  type Sender,
} from "@/lib/use-publish";
import {
  FORK_BANNER,
  failureTitle,
  placeOf,
  sentLead,
  sentTitle,
} from "./publish-copy";
import { claimFocus, keepFocusIn } from "./step-focus";
import { WalletPicker } from "./wallet-picker";

/*
 * The steps every wallet transaction goes through, whatever it does: choose a wallet, review the
 * quote, wait while X Layer includes it, read the result. Only the review's facts and the result
 * know what the transaction is; everything else here is shared by tape-outs, processor creation
 * and mints.
 */

export type FlowView = "wallet" | "review" | "sent" | "result";

const VIEW_ORDER: readonly FlowView[] = ["wallet", "review", "sent", "result"];

/** The step a state belongs to. Focus moves to a step's heading only when the step changes. */
export function flowViewOf<Q, C>(state: PublishState<Q, C>): FlowView | null {
  switch (state.status) {
    case "idle":
      return null;
    case "picking-wallet":
      return "wallet";
    case "connecting":
    case "switching-chain":
      // A wallet the session already connected is reconnected in place, on the review it leads to.
      return state.preselected ? "review" : "wallet";
    case "quoting":
    case "reviewing":
    case "requoting":
    case "awaiting-signature":
      return "review";
    case "pending":
    case "confirming":
    case "locating":
      return "sent";
    case "done":
      return "result";
    case "error":
      switch (state.resume.step) {
        case "wallet":
          return "wallet";
        case "confirm":
        case "elsewhere":
          return "sent";
        default:
          return "review";
      }
  }
}

/** The quote on screen in this state, if any. */
export function quoteOf<Q, C>(state: PublishState<Q, C>): Q | null {
  switch (state.status) {
    case "reviewing":
    case "requoting":
    case "awaiting-signature":
    case "pending":
    case "confirming":
    case "locating":
    case "done":
      return state.quote;
    case "error":
      return state.resume.step === "sign" ||
        state.resume.step === "confirm" ||
        state.resume.step === "elsewhere"
        ? state.resume.quote
        : null;
    default:
      return null;
  }
}

/** Who signs, or signed: the connected wallet and account, once there is one. */
function sessionOf<Q, C>(state: PublishState<Q, C>): Sender | null {
  switch (state.status) {
    case "switching-chain":
    case "quoting":
    case "reviewing":
    case "requoting":
    case "awaiting-signature":
    case "pending":
    case "confirming":
    case "locating":
    case "done":
      return state.session;
    case "error":
      return state.resume.step === "wallet" ? null : state.resume.session;
    default:
      return null;
  }
}

/** The name of the wallet that signs in this state, for copy. */
export function walletNameOf<Q, C>(state: PublishState<Q, C>): string {
  if (state.status === "connecting") return state.wallet.name;
  return sessionOf(state)?.wallet?.name ?? "your wallet";
}

const TONE_ICONS: Record<
  NoticeTone,
  { Icon: (props: IconProps) => ReactElement; className: string }
> = {
  info: { Icon: IconInfo, className: "text-signal-hi-ink" },
  caution: { Icon: IconCaution, className: "text-caution-ink" },
  fault: { Icon: IconFault, className: "text-fault-ink" },
  pass: { Icon: IconPass, className: "text-pass-ink" },
};

/** "Step 2 of 4" for the step on screen, set by FlowSteps. */
const StepPosition = createContext<string | null>(null);

/**
 * A step's heading and where the step sits in the flow. It takes focus when it mounts, which
 * happens when the step changes, and a dialog that opens on it focuses it first.
 */
export function StepHeading({
  tone,
  children,
}: {
  tone?: NoticeTone;
  children: ReactNode;
}): ReactElement {
  const icon = tone ? TONE_ICONS[tone] : null;
  const position = use(StepPosition);
  return (
    <div className="space-y-0.5">
      <h3
        ref={claimFocus}
        tabIndex={-1}
        data-dialog-focus=""
        data-step-heading=""
        className="flex items-center gap-2 rounded-chip text-h3"
      >
        {icon ? (
          <icon.Icon size={20} className={cx("shrink-0", icon.className)} />
        ) : null}
        {children}
      </h3>
      {position ? <p className="text-meta text-graphite">{position}</p> : null}
    </div>
  );
}

export function Actions({ children }: { children: ReactNode }): ReactElement {
  return <div className="flex flex-wrap gap-2 pt-1">{children}</div>;
}

/**
 * What a step says about the action under way, and its buttons, at the end of the step. Inside a
 * dialog it stays in view at the bottom while the review above it scrolls, so a notice about the
 * button just pressed is always next to it. Chrome keeps a sticky box inside its scroller's
 * padding, so the footer sits that padding lower, flush with the dialog's edge.
 */
export function StepFooter({
  children,
}: {
  children: ReactNode;
}): ReactElement {
  return (
    <div className="space-y-3 in-data-dialog-body:sticky in-data-dialog-body:-bottom-6 in-data-dialog-body:z-10 in-data-dialog-body:-mx-5 in-data-dialog-body:-mb-6 in-data-dialog-body:border-t in-data-dialog-body:border-rule in-data-dialog-body:bg-paper in-data-dialog-body:px-5 in-data-dialog-body:pt-3 in-data-dialog-body:pb-5">
      {children}
    </div>
  );
}

/** Something under way. FlowSteps' status line announces it, so it is not a live region itself. */
export function Working({ children }: { children: ReactNode }): ReactElement {
  return (
    <div className="flex items-start gap-2 text-graphite">
      <IconSpinner className="mt-1 shrink-0" />
      <span>{children}</span>
    </div>
  );
}

/** A transaction hash, linked to the explorer only when it is on X Layer itself. */
export function TransactionLink({
  hash,
  network,
}: {
  hash: Hex;
  network: ChainNetwork;
}): ReactElement {
  return (
    <HexValue
      value={hash}
      label="transaction hash"
      head={8}
      tail={6}
      size="sm"
      {...(network === "x-layer" ? { href: X_LAYER.explorer.txUrl(hash) } : {})}
    />
  );
}

/** The banner a step shows when its answers come from a local fork of X Layer. */
export function ForkBanner({
  network,
}: {
  network: ChainNetwork;
}): ReactElement | null {
  if (network !== "local-fork") return null;
  return (
    <Notice tone="caution" title={FORK_BANNER.title}>
      {FORK_BANNER.body}
    </Notice>
  );
}

const ADDRESS_IN_TEXT = /(0x[0-9a-fA-F]{40})(?![0-9a-fA-F])/;

/** Copy that names contract addresses, with each address shortened and copyable like the rest of the page. */
function TextWithAddresses({ text }: { text: string }): ReactElement {
  const parts = text.split(ADDRESS_IN_TEXT);
  return (
    <>
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          <HexValue
            // A part's place in the sentence is its identity; the same address can appear twice.
            key={`${index}:${part}`}
            value={part}
            label="address"
            size="sm"
          />
        ) : (
          <Fragment key={`${index}:${part}`}>{part}</Fragment>
        ),
      )}
    </>
  );
}

/** Why a quote can't go to the wallet, listed at the top of the review. */
export function BlockedNotice({
  title,
  blockers,
}: {
  title: string;
  blockers: readonly string[];
}): ReactElement {
  const [only] = blockers;
  return (
    <Notice tone="caution" title={title}>
      {blockers.length === 1 && only !== undefined ? (
        <TextWithAddresses text={only} />
      ) : (
        <ul className="mt-1 list-disc space-y-1 pl-5">
          {blockers.map((blocker) => (
            <li key={blocker}>
              <TextWithAddresses text={blocker} />
            </li>
          ))}
        </ul>
      )}
    </Notice>
  );
}

/**
 * What a step that failed says happened. A failure that carries a transaction the wallet sent
 * anyway, on another network or changed, says so and shows its hash, whatever the step.
 */
export function FailureNotice({
  failure,
  title,
  action,
}: {
  failure: PublishFailure;
  title: string;
  action?: ReactNode;
}): ReactElement {
  return (
    <Notice tone="fault" live title={title} action={action}>
      {failure.message}
      {failure.txHash === undefined ? null : (
        <span className="mt-1 block">
          Transaction{" "}
          <HexValue
            value={failure.txHash}
            label="transaction hash"
            head={8}
            tail={6}
            size="sm"
          />
        </span>
      )}
    </Notice>
  );
}

/** What the review step calls its parts, for one kind of transaction. */
export interface ReviewWords {
  /** The step heading: "Review before you publish". */
  title: string;
  /** What the primary button does: "Publish parent circuit". */
  verb: string;
  /** What a failure at the wallet's prompt means: "Not published". */
  notDone: string;
  /** What the quote reads, shown while it does. */
  checking: ReactNode;
  /** The title over a quote's blockers: "This can't be published yet". */
  blocked: string;
  /** What approving in the wallet does: "publish". */
  approveTo: string;
}

/**
 * The review step of any transaction: what is under way, a failure, or the quote and its buttons.
 * A blocked quote leads with why; notices about the button just pressed sit right above it.
 */
export function ReviewFrame<
  Q extends { ready: boolean; blockers: string[] },
  C,
>({
  state,
  publish,
  cancel,
  words,
  children,
}: {
  state: PublishState<Q, C>;
  publish: PublishController<Q, C>;
  cancel: ReactNode;
  words: ReviewWords;
  /** The quote's facts for the user to agree to. */
  children: (quote: Q) => ReactNode;
}): ReactElement {
  const heading = <StepHeading>{words.title}</StepHeading>;
  const walletName = walletNameOf(state);
  if (state.status === "connecting" || state.status === "switching-chain") {
    return (
      <>
        {heading}
        <Working>
          {state.status === "connecting"
            ? `Connecting ${walletName} again`
            : `Switch to X Layer in ${walletName}`}
        </Working>
        <StepFooter>
          <Actions>{cancel}</Actions>
        </StepFooter>
      </>
    );
  }
  if (state.status === "quoting") {
    return (
      <>
        {heading}
        <Working>{words.checking}</Working>
        <StepFooter>
          <Actions>{cancel}</Actions>
        </StepFooter>
      </>
    );
  }
  if (state.status === "error" && state.resume.step === "quote") {
    return (
      <>
        {heading}
        <StepFooter>
          <FailureNotice
            failure={state.failure}
            title={failureTitle(state.resume, words.notDone)}
          />
          <Actions>
            <Button variant="primary" onClick={keepFocusIn(publish.requote)}>
              Check again
            </Button>
            {cancel}
          </Actions>
        </StepFooter>
      </>
    );
  }
  const quote = quoteOf(state);
  if (quote === null || state.status === "idle") {
    return (
      <>
        {heading}
        <StepFooter>
          <Actions>{cancel}</Actions>
        </StepFooter>
      </>
    );
  }
  const requoting = state.status === "requoting";
  const signing = state.status === "awaiting-signature";
  const change = state.status === "reviewing" ? state.change : null;
  return (
    <>
      {heading}
      {quote.ready ? null : (
        <BlockedNotice title={words.blocked} blockers={quote.blockers} />
      )}
      {children(quote)}
      <StepFooter>
        {change?.kind === "changed" ? (
          <Notice tone="caution" title="The quote changed">
            {change.message}
          </Notice>
        ) : null}
        {change?.kind === "blocked" ? (
          <Notice tone="caution" title="This can't go to your wallet right now">
            The quote GateQuest took just before your wallet's prompt found the
            problem listed at the top. Nothing was sent.
          </Notice>
        ) : null}
        {state.status === "error" ? (
          <FailureNotice
            failure={state.failure}
            title={failureTitle(state.resume, words.notDone)}
          />
        ) : null}
        {signing ? (
          <Notice tone="info" title={`Confirm in ${walletName}`}>
            Your wallet has the transaction. Approve it there to{" "}
            {words.approveTo}, or reject it to stop. Nothing is sent until you
            approve.
          </Notice>
        ) : null}
        <Actions>
          {quote.ready ? (
            <Button
              variant="primary"
              loading={requoting || signing}
              loadingLabel={
                signing
                  ? `Confirm in ${walletName}`
                  : "Checking the quote again"
              }
              onClick={publish.publish}
            >
              {words.verb}
            </Button>
          ) : (
            <Button variant="primary" onClick={keepFocusIn(publish.requote)}>
              Check again
            </Button>
          )}
          {canStartOver(state) ? (
            <Button
              onClick={() => publish.start(state.flow)}
              disabled={requoting}
            >
              Use another wallet
            </Button>
          ) : null}
          {cancel}
        </Actions>
      </StepFooter>
    </>
  );
}

/** Choosing and connecting a wallet, for any transaction. */
export function WalletStep<Q, C>({
  state,
  publish,
  what,
  cancel,
}: {
  state: PublishState<Q, C>;
  publish: PublishController<Q, C>;
  /** What the wallet will sign: "the tape-out". */
  what: string;
  cancel: ReactNode;
}): ReactElement {
  const wallets =
    state.status === "picking-wallet" ||
    state.status === "connecting" ||
    state.status === "switching-chain"
      ? state.wallets
      : state.status === "error" && state.resume.step === "wallet"
        ? state.resume.wallets
        : null;
  const busy =
    state.status === "connecting"
      ? { uuid: state.wallet.uuid, label: `Approve in ${state.wallet.name}` }
      : state.status === "switching-chain"
        ? {
            uuid: state.session.wallet.uuid,
            label: `Switch to X Layer in ${state.session.wallet.name}`,
          }
        : null;
  return (
    <>
      <StepHeading>Choose a wallet</StepHeading>
      <p className="max-w-measure text-graphite">
        Your browser wallet signs {what}. GateQuest prepares and checks it, and
        never sees your keys or seed phrase.
      </p>
      <WalletPicker
        wallets={wallets}
        busy={busy}
        what={what}
        onPick={publish.connect}
        onLookAgain={publish.lookAgain}
      />
      <StepFooter>
        {state.status === "error" && state.resume.step === "wallet" ? (
          <FailureNotice
            failure={state.failure}
            title={failureTitle(state.resume, "")}
          />
        ) : null}
        <Actions>{cancel}</Actions>
      </StepFooter>
    </>
  );
}

/** A sent transaction while GateQuest waits for its receipt and checks it. */
export function SentStep<Q, C>({
  state,
  publish,
  network,
  what,
  cancel,
}: {
  state: PublishState<Q, C>;
  publish: PublishController<Q, C>;
  network: ChainNetwork;
  /** What the wallet sent: "the tape-out". */
  what: string;
  cancel: ReactNode;
}): ReactElement {
  const place = placeOf(network);
  const hash =
    state.status === "pending" ||
    state.status === "confirming" ||
    state.status === "locating"
      ? state.txHash
      : state.status === "error" &&
          (state.resume.step === "confirm" || state.resume.step === "elsewhere")
        ? state.resume.txHash
        : null;
  const wallet =
    state.status === "error" && state.resume.step === "elsewhere"
      ? state.resume.session.wallet
      : null;
  return (
    <>
      <StepHeading>{sentTitle(network)}</StepHeading>
      <p className="max-w-measure text-graphite">{sentLead(what)}</p>
      {hash ? (
        <p className="text-meta text-graphite">
          Transaction <TransactionLink hash={hash} network={network} />
        </p>
      ) : null}
      {state.status === "pending" || state.status === "confirming" ? (
        <Working>
          Waiting for {place} to include it, then reading the result back
        </Working>
      ) : null}
      {state.status === "locating" ? (
        <Working>Looking for this transaction on {place}</Working>
      ) : null}
      <StepFooter>
        {state.status === "locating" ? (
          <Notice
            tone="caution"
            title="Your wallet sent a different transaction"
          >
            {state.failure.message}
          </Notice>
        ) : null}
        {state.status === "error" ? (
          <FailureNotice
            failure={state.failure}
            title={failureTitle(state.resume, "")}
          />
        ) : null}
        <Actions>
          {state.status === "pending" || state.status === "confirming" ? (
            <Button variant="quiet" onClick={publish.stopChecking}>
              Stop checking
            </Button>
          ) : null}
          {state.status === "error" && state.resume.step === "confirm" ? (
            <Button variant="primary" onClick={publish.checkAgain}>
              Check again
            </Button>
          ) : null}
          {state.status === "error" &&
          state.resume.step === "elsewhere" &&
          wallet !== null &&
          state.resume.absent ? (
            <Button
              variant="primary"
              onClick={() => publish.start(state.flow, wallet)}
            >
              Quote again
            </Button>
          ) : null}
          {state.status === "error" && state.resume.step === "elsewhere" ? (
            <Button
              variant={state.resume.absent ? "secondary" : "primary"}
              onClick={keepFocusIn(publish.locateAgain)}
            >
              Look on {place} again
            </Button>
          ) : null}
          {cancel}
        </Actions>
      </StepFooter>
    </>
  );
}

type DoneState<Q, C> = Extract<PublishState<Q, C>, { status: "done" }>;

/** What the flow's status line says about a quote, and about a result, for one kind of transaction. */
export interface FlowAnnouncer<Q, C> {
  /** "Quote ready: 0.0013 OKB publishing fee. Review it, then publish." or why it is blocked. */
  quote(quote: Q): string;
  /** The result in one sentence: its title and what it means. */
  result(state: DoneState<Q, C>): string;
}

/**
 * What the status line says in this state. Faults are announced by their own alert, so an error
 * clears the line. Kept short: the step on screen holds the details.
 */
function announcement<Q extends { network: ChainNetwork }, C>(
  state: PublishState<Q, C>,
  network: ChainNetwork,
  announcer: FlowAnnouncer<Q, C>,
): string {
  const place = placeOf(network);
  const walletName = walletNameOf(state);
  switch (state.status) {
    case "idle":
    case "error":
      return "";
    case "picking-wallet":
      if (state.wallets === null) return "Looking for browser wallets.";
      return state.wallets.length === 0
        ? "No browser wallet found."
        : `${state.wallets.length === 1 ? "1 wallet" : `${state.wallets.length} wallets`} found.`;
    case "connecting":
      return `Approve the connection in ${walletName}.`;
    case "switching-chain":
      return `Switch to X Layer in ${walletName}.`;
    case "quoting":
      return `Checking ${place}.`;
    case "reviewing":
      return state.change?.kind === "changed"
        ? `The quote changed. ${state.change.message}`
        : announcer.quote(state.quote);
    case "requoting":
      return "Checking the quote again.";
    case "awaiting-signature":
      return `Confirm in ${walletName}. Nothing is sent until you approve.`;
    case "pending":
    case "confirming":
      return `Sent. Waiting for ${place} to include it.`;
    case "locating":
      return `Looking for the transaction on ${place}.`;
    case "done":
      return announcer.result(state);
  }
}

/**
 * Every step of one wallet transaction, in order. The review and the result are the
 * transaction's own; choosing a wallet and waiting for X Layer look the same for all of them.
 * Each step is keyed by its name, so its heading mounts, and takes focus, when the step changes,
 * and one status line stays mounted throughout, so a screen reader hears each change.
 */
export function FlowSteps<Q extends { network: ChainNetwork }, C>({
  publish,
  network: configured,
  what,
  review,
  result,
  announcer,
  onCancel,
}: {
  publish: PublishController<Q, C>;
  /**
   * The network this build's quotes and confirmations read from. Until a quote says where its
   * answers came from, the steps go by this, so a local fork is named from the first step on.
   */
  network: ChainNetwork;
  /** What the wallet signs: "the tape-out". */
  what: string;
  /** The review step, from quoting until the wallet has the transaction. */
  review: (cancel: ReactNode) => ReactNode;
  result: (state: DoneState<Q, C>) => ReactNode;
  announcer: FlowAnnouncer<Q, C>;
  /** Called after Cancel dropped the transaction, such as to close a dialog. */
  onCancel?: () => void;
}): ReactElement | null {
  const { state } = publish;
  const view = flowViewOf(state);
  if (view === null) return null;

  function cancel(): void {
    publish.cancel();
    onCancel?.();
  }
  const cancelButton = canStartOver(state) ? (
    <Button variant="quiet" onClick={cancel}>
      Cancel
    </Button>
  ) : null;
  const network = quoteOf(state)?.network ?? configured;

  let step: ReactNode;
  switch (view) {
    case "wallet":
      step = (
        <WalletStep
          state={state}
          publish={publish}
          what={what}
          cancel={cancelButton}
        />
      );
      break;
    case "review":
      step = review(cancelButton);
      break;
    case "sent":
      step = (
        <SentStep
          state={state}
          publish={publish}
          network={network}
          what={what}
          cancel={cancelButton}
        />
      );
      break;
    case "result":
      step = state.status === "done" ? result(state) : null;
      break;
  }
  const position = `Step ${VIEW_ORDER.indexOf(view) + 1} of ${VIEW_ORDER.length}`;
  return (
    <div data-flow-steps="" className="space-y-5">
      <output className="sr-only">
        {announcement(state, network, announcer)}
      </output>
      <ForkBanner network={network} />
      <StepPosition value={position}>
        <Fragment key={view}>{step}</Fragment>
      </StepPosition>
    </div>
  );
}
