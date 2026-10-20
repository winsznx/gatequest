"use client";

import {
  type ChainNetwork,
  type Hex,
  netlistDigest,
  type TapeoutConfirmation,
  type TapeoutQuote,
  X_LAYER,
} from "@gatequest/tapeout";
import { type ReactElement, type ReactNode, useRef } from "react";
import { hexToBytes } from "viem";
import { circuitPath } from "@/components/modules/circuit-target";
import { Button } from "@/components/ui/button";
import { ButtonLink } from "@/components/ui/button-link";
import { HexValue } from "@/components/ui/hex-value";
import { IconInfo, IconSpinner } from "@/components/ui/icons";
import { Notice } from "@/components/ui/notice";
import type { Configured, PublishTarget } from "@/lib/publish-config";
import {
  canStartOver,
  type PublishController,
  type PublishState,
} from "@/lib/use-publish";
import {
  type FlowView,
  ForkBanner,
  flowViewOf,
  walletNameOf,
} from "./flow-steps";
import {
  entrySummary,
  failureTitle,
  placeOf,
  statusCopy,
} from "./publish-copy";

type TapeoutState = PublishState<TapeoutQuote, TapeoutConfirmation>;
type DoneState = Extract<TapeoutState, { status: "done" }>;

/** The dialog's title for a failure at the wallet's prompt, so the panel names it the same way. */
const NOT_DONE = "Not published";

interface Progress {
  text: string;
  /** True while GateQuest or X Layer works; false while it waits on the learner. */
  working: boolean;
}

/** Where a publish under way stands, in a few words for the panel that opened it. */
function progressOf(
  state: TapeoutState,
  network: ChainNetwork,
): Progress | null {
  const place = placeOf(network);
  const wallet = walletNameOf(state);
  switch (state.status) {
    case "picking-wallet":
      return { text: "Waiting for you to choose a wallet.", working: false };
    case "connecting":
      return {
        text: `Waiting for you to approve the connection in ${wallet}.`,
        working: false,
      };
    case "switching-chain":
      return {
        text: `Waiting for you to switch ${wallet} to X Layer.`,
        working: false,
      };
    case "quoting":
      return { text: `Checking the quote on ${place}.`, working: true };
    case "reviewing":
      return { text: "Waiting for you to review the quote.", working: false };
    case "requoting":
      return { text: "Checking the quote again.", working: true };
    case "awaiting-signature":
      return {
        text: `Waiting for you to approve or reject the request in ${wallet}.`,
        working: false,
      };
    case "pending":
    case "confirming":
      return {
        text: `Sent. Waiting for ${place} to include it. Don't send it again.`,
        working: true,
      };
    case "locating":
      return {
        text: `Looking for the transaction on ${place}. Don't send it again.`,
        working: true,
      };
    default:
      return null;
  }
}

/** What the button that reopens the wizard says, by the step it opens on. */
const OPEN_LABELS: Record<FlowView, string> = {
  wallet: "Back to choosing a wallet",
  review: "Back to the review",
  sent: "Show progress",
  result: "Show the result",
};

const TX_LINK =
  "rounded-chip text-signal-hi-ink underline decoration-signal-hi-ink/40 underline-offset-2 hover:decoration-current";

export interface PublishEntryProps {
  /** Where this build publishes, or why publishing is switched off. */
  target: Configured<PublishTarget>;
  /** The network this build publishes through, named before anything is quoted there. */
  network: ChainNetwork;
  /** Asked as the entry mounts: true when it should take focus, as after the wizard closed. */
  claimFocus: () => boolean;
  publish: PublishController<TapeoutQuote, TapeoutConfirmation>;
  /** keccak256 of the board's compiled bytes, to tell whether the published circuit is still the board. */
  digest: Hex;
  /** Where the circuit lives, as a sentence names it: "GateQuest's processor". */
  processor: string;
  /** Starts a publish of the board on screen and opens the wizard. */
  onStart: () => void;
  /** Opens the wizard on the publish under way. */
  onOpen: () => void;
  /** Runs the machine on the verified circuit. */
  onRun: () => void;
  /** Whether the machine runs on a published circuit now. */
  running: boolean;
}

/** What the entry's status line says: where a publish stands, or how it ended. */
function entryAnnouncement(
  state: TapeoutState,
  network: ChainNetwork,
  processor: string,
): string {
  if (state.status === "error") {
    return `${failureTitle(state.resume, NOT_DONE)}: ${state.failure.message}`;
  }
  if (state.status === "done") {
    const context = { processor, fee: state.quote.fee ?? 0n };
    return `${statusCopy(state.confirmation, context).title}: ${entrySummary(state.confirmation, context)}`;
  }
  return progressOf(state, network)?.text ?? "";
}

/**
 * Publishing, as the "Compiled for X Layer" panel offers it: the button that starts it, where a
 * publish under way stands, and what a finished one produced. The wizard does the work; this only
 * opens it and says where things are. One status line stays mounted, so a publish that moves on
 * while the wizard is closed is still announced, and focus follows the control that replaced the
 * one it was on.
 */
export function PublishEntry({
  target,
  network,
  claimFocus,
  publish,
  digest,
  processor,
  onStart,
  onOpen,
  onRun,
  running,
}: PublishEntryProps): ReactElement {
  /** Whether focus was in this entry when the user last moved it, so a swap here can hand it on. */
  const focusInside = useRef(false);

  if (!target.ok) {
    return (
      <Notice tone="fault" title="Publishing is switched off">
        {target.problem}
      </Notice>
    );
  }

  /**
   * Takes focus when the entry mounts after the wizard closed, and follows where focus is: in the
   * entry, or moved by the user to something else on the page.
   */
  function watchFocus(entry: HTMLDivElement | null): (() => void) | undefined {
    if (entry === null) return undefined;
    const focusIn = (): void => {
      focusInside.current = true;
    };
    // Focus that leaves for another control is the user's choice; focus lost with a removed
    // control has no new target, and the entry hands it on when its content changes.
    const focusOut = (event: FocusEvent): void => {
      if (
        event.relatedTarget instanceof Node &&
        !entry.contains(event.relatedTarget)
      ) {
        focusInside.current = false;
      }
    };
    entry.addEventListener("focusin", focusIn);
    entry.addEventListener("focusout", focusOut);
    if (claimFocus()) {
      (
        entry.querySelector<HTMLElement>("button") ??
        entry.querySelector<HTMLElement>("a[href]") ??
        entry
      ).focus();
    }
    return () => {
      entry.removeEventListener("focusin", focusIn);
      entry.removeEventListener("focusout", focusOut);
    };
  }

  /**
   * Content for a new phase mounts in place of the old one. When the control that had focus left
   * with the old content, focus lands on <body>; the new content's first control takes it instead.
   */
  function keepFocus(content: HTMLDivElement | null): void {
    if (
      content === null ||
      !focusInside.current ||
      document.activeElement !== document.body
    ) {
      return;
    }
    (
      content.querySelector<HTMLElement>("button") ??
      content.querySelector<HTMLElement>("a[href]") ??
      content.closest<HTMLElement>("[tabindex]") ??
      content
    ).focus();
  }

  const { state } = publish;
  const view = flowViewOf(state);
  const progress = progressOf(state, network);
  let phase: string;
  let content: ReactNode;
  if (state.status === "idle") {
    phase = "idle";
    content = (
      <>
        <p className="text-meta text-graphite">
          Publish it on {processor} from your own wallet. You see the exact fee
          before your wallet asks you to sign.
          {target.value.origin === "override" ? (
            <>
              {" "}
              Test target:{" "}
              <HexValue
                value={target.value.cpu}
                label="test processor address"
                size="sm"
              />
            </>
          ) : null}
        </p>
        <Button variant="primary" onClick={onStart}>
          Publish this parent circuit
        </Button>
      </>
    );
  } else if (progress !== null) {
    phase = "progress";
    content = (
      <>
        <p className="flex items-start gap-2 text-meta text-ink">
          {progress.working ? (
            <IconSpinner className="mt-0.5 shrink-0" />
          ) : (
            <IconInfo
              size={16}
              className="mt-0.5 shrink-0 text-signal-hi-ink"
            />
          )}
          <span>{progress.text}</span>
        </p>
        <Button onClick={onOpen}>{OPEN_LABELS[view ?? "review"]}</Button>
      </>
    );
  } else if (state.status === "error") {
    phase = "error";
    content = (
      <Notice
        tone="fault"
        title={failureTitle(state.resume, NOT_DONE)}
        action={
          <Button onClick={onOpen}>{OPEN_LABELS[view ?? "review"]}</Button>
        }
      >
        {state.failure.message}
        {state.failure.txHash === undefined ? null : (
          <span className="mt-1 block">
            Transaction{" "}
            <HexValue
              value={state.failure.txHash}
              label="transaction hash"
              head={8}
              tail={6}
              size="sm"
            />
          </span>
        )}
      </Notice>
    );
  } else if (state.status === "done") {
    phase = "done";
    content = (
      <Finished
        state={state}
        processor={processor}
        digest={digest}
        running={running}
        onStart={onStart}
        onOpen={onOpen}
        onRun={onRun}
      />
    );
  } else {
    phase = "none";
    content = null;
  }

  return (
    <div ref={watchFocus} tabIndex={-1} className="space-y-3 rounded-control">
      <output className="sr-only">
        {entryAnnouncement(state, network, processor)}
      </output>
      <ForkBanner network={network} />
      <div key={phase} ref={keepFocus} className="space-y-3">
        {content}
      </div>
    </div>
  );
}

function Finished({
  state,
  processor,
  digest,
  running,
  onStart,
  onOpen,
  onRun,
}: {
  state: DoneState;
  processor: string;
  digest: Hex;
  running: boolean;
  onStart: () => void;
  onOpen: () => void;
  onRun: () => void;
}): ReactElement {
  const { confirmation, quote } = state;
  const context = { processor, fee: quote.fee ?? 0n };
  const copy = statusCopy(confirmation, context);
  const onXLayer = confirmation.network === "x-layer";
  const circuitId =
    confirmation.status === "PUBLISHED_VERIFIED" ||
    confirmation.status === "PUBLISHED_STORED" ||
    confirmation.status === "PUBLISHED_UNVERIFIED"
      ? confirmation.circuitId
      : null;
  const boardChanged = netlistDigest(hexToBytes(quote.bytes)) !== digest;
  const offerStart =
    canStartOver(state) &&
    (boardChanged || confirmation.status === "PUBLISH_FAILED");
  const republish = boardChanged && circuitId !== null;

  return (
    <>
      <Notice
        tone={copy.tone}
        title={copy.title}
        action={
          <>
            {confirmation.status === "PUBLISHED_VERIFIED" &&
            onXLayer &&
            !running ? (
              <Button variant="primary" onClick={onRun}>
                Run on X Layer
              </Button>
            ) : null}
            {circuitId !== null && onXLayer ? (
              <ButtonLink href={circuitPath(quote.cpu, circuitId)}>
                Open circuit #{String(circuitId)}
              </ButtonLink>
            ) : null}
            <Button variant="quiet" onClick={onOpen}>
              Show the result
            </Button>
          </>
        }
      >
        {entrySummary(confirmation, context)}
        {onXLayer ? (
          <span className="mt-1 block">
            <a
              href={X_LAYER.explorer.txUrl(confirmation.txHash)}
              target="_blank"
              rel="noreferrer"
              className={TX_LINK}
            >
              View the transaction on {X_LAYER.explorer.name}
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          </span>
        ) : null}
      </Notice>
      {offerStart ? (
        <div className="space-y-2">
          {republish ? (
            <p className="text-meta text-graphite">
              Your board has changed since you published it.
            </p>
          ) : null}
          <Button variant="primary" onClick={onStart}>
            {republish ? "Publish this version" : "Publish this parent circuit"}
          </Button>
        </div>
      ) : null}
    </>
  );
}
