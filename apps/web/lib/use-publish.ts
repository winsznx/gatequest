"use client";

import {
  type Address,
  type Hex,
  placeOf,
  type TransactionLookup,
} from "@gatequest/tapeout";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  checkSentTransaction,
  connectWallet,
  discoverWallets,
  ensureXLayer,
  explainWalletError,
  type PreparedTransaction,
  sendPreparedTransaction,
  sentCheckError,
  WalletError,
  type WalletInfo,
} from "./wallet";

/*
 * One transaction the user's own wallet signs, from finding the wallet to checking what the
 * transaction did on X Layer. The machine is the same for a tape-out, for creating a processor and
 * for minting transistors; a PublishFlow supplies the quote, the transaction and the confirmation.
 *
 * idle -> picking-wallet -> connecting -> switching-chain -> quoting -> reviewing -> requoting
 *   -> awaiting-signature -> pending -> confirming -> done, or error from any step that can fail.
 * A wallet that reports sending the transaction somewhere else goes from pending or confirming to
 * locating, where X Layer is asked whether it knows the hash, and confirming resumes when it does.
 * A transaction this browser sent before a reload comes back straight into confirming.
 *
 * Every step starts in an event handler and runs on in that handler's promise chain; the only
 * effect cancels reads still in flight when the component goes away. Once the wallet holds a
 * transaction, the machine refuses to reset or start over until that transaction has a receipt,
 * or X Layer says it does not know it, so it can never be forgotten and sent twice.
 */

/** What one kind of transaction needs from the chain. `Q` is its quote, `C` its confirmation. */
export interface PublishFlow<Q, C> {
  /** Reads and simulates everything the transaction depends on, for this account. */
  quote(from: Address, signal: AbortSignal): Promise<Q>;
  /**
   * What differs in `fresh` from the quote the user reviewed in a way that needs their review
   * again; null when `fresh` can go to the wallet as it is.
   */
  changeSince(reviewed: Q, fresh: Q): QuoteChange | null;
  /** The transaction for the wallet. Throws when `quote` cannot be sent: not ready, or too old. */
  transaction(quote: Q): PreparedTransaction;
  /** Waits for the transaction and checks what it did. */
  confirm(txHash: Hex, quote: Q, signal: AbortSignal): Promise<C>;
  /** A confirmation without a receipt yet: the transaction may still be mined, so it must not be sent again. */
  isUnresolved(confirmation: C): boolean;
  /** Whether the network knows a transaction, for one the wallet reported sending elsewhere. */
  locate(txHash: Hex, signal: AbortSignal): Promise<TransactionLookup>;
  /** Plain copy for a quote or a confirmation that failed. */
  explainFailure(error: unknown, step: "quote" | "confirm"): PublishFailure;
  /** Keeps a sent transaction in this browser until a receipt says what it did. */
  recorder?: SentRecorder<Q, C>;
}

/** Where a flow keeps the transactions it sent, so a reload can pick them up again. */
export interface SentRecorder<Q, C> {
  /** The wallet returned this hash for a transaction built from `quote`. */
  sent(txHash: Hex, quote: Q, from: Address): void;
  /** A confirmation came back; the recorder forgets the transaction once it has a receipt. */
  confirmed(txHash: Hex, confirmation: C): void;
  /** The network said it has no record of the transaction, which went elsewhere; forget it. */
  absent(txHash: Hex): void;
}

export type QuoteChange =
  /** The fresh quote is not ready; its own blockers say why. */
  | { kind: "blocked" }
  /** Something the user agreed to is different now. */
  | { kind: "changed"; message: string };

export interface PublishFailure {
  code: string;
  /** What happened and what to do next. */
  message: string;
  /** A transaction the wallet did send although the step failed, such as one sent on another network. */
  txHash?: Hex;
}

export interface WalletSession {
  wallet: WalletInfo;
  /** The account the wallet shared, checksummed. Quotes are taken for it, and only it may sign. */
  account: Address;
}

/**
 * Who sent a transaction. The wallet is null for one this page picked up from storage after a
 * reload: it was sent from this browser, but no wallet has been connected since.
 */
export interface Sender {
  wallet: WalletInfo | null;
  account: Address;
}

/** A transaction this browser sent, as a page picks it up again after a reload. */
export interface SentTransaction<Q> {
  txHash: Hex;
  quote: Q;
  from: Address;
}

/** Where a failed step picks up again. */
export type Resume<Q> =
  | { step: "wallet"; wallets: readonly WalletInfo[]; wallet: WalletInfo }
  | { step: "quote"; session: WalletSession }
  | { step: "sign"; session: WalletSession; quote: Q }
  | { step: "confirm"; session: Sender; quote: Q; txHash: Hex }
  /**
   * The wallet reported sending the transaction elsewhere. Nothing is offered again until X Layer
   * has said it does not know the hash (`absent`).
   */
  | {
      step: "elsewhere";
      session: WalletSession;
      quote: Q;
      txHash: Hex;
      absent: boolean;
    };

interface Flowing<Q, C> {
  flow: PublishFlow<Q, C>;
}

export type PublishState<Q, C> =
  | { status: "idle" }
  | (Flowing<Q, C> & {
      status: "picking-wallet";
      /** null while the page is still asking wallets to announce themselves. */
      wallets: readonly WalletInfo[] | null;
    })
  | (Flowing<Q, C> & {
      status: "connecting";
      wallets: readonly WalletInfo[];
      wallet: WalletInfo;
      /** The wallet was connected earlier in this session, so the user did not pick it again. */
      preselected: boolean;
    })
  | (Flowing<Q, C> & {
      status: "switching-chain";
      wallets: readonly WalletInfo[];
      session: WalletSession;
      preselected: boolean;
    })
  | (Flowing<Q, C> & { status: "quoting"; session: WalletSession })
  | (Flowing<Q, C> & {
      status: "reviewing";
      session: WalletSession;
      quote: Q;
      /** Why the review is shown again after the user asked to publish; null on the first review. */
      change: QuoteChange | null;
    })
  | (Flowing<Q, C> & {
      status: "requoting";
      session: WalletSession;
      /** The quote the user reviewed, still shown while it is taken again. */
      quote: Q;
    })
  | (Flowing<Q, C> & {
      status: "awaiting-signature";
      session: WalletSession;
      quote: Q;
    })
  | (Flowing<Q, C> & {
      status: "pending";
      session: Sender;
      quote: Q;
      txHash: Hex;
    })
  | (Flowing<Q, C> & {
      status: "confirming";
      session: Sender;
      quote: Q;
      txHash: Hex;
      /** The previous confirmation while it is checked again; null on the first check. */
      last: C | null;
    })
  | (Flowing<Q, C> & {
      status: "locating";
      session: WalletSession;
      quote: Q;
      txHash: Hex;
      /** What the wallet reported, shown while X Layer is asked about the hash. */
      failure: PublishFailure;
    })
  | (Flowing<Q, C> & {
      status: "done";
      session: Sender;
      quote: Q;
      txHash: Hex;
      confirmation: C;
    })
  | (Flowing<Q, C> & {
      status: "error";
      failure: PublishFailure;
      resume: Resume<Q>;
    });

export type PublishEvent<Q, C> =
  | { type: "start"; flow: PublishFlow<Q, C> }
  | { type: "wallets-found"; wallets: readonly WalletInfo[] }
  | { type: "look-again" }
  | { type: "connect"; wallet: WalletInfo; preselected?: boolean }
  | { type: "connected"; account: Address }
  | { type: "on-x-layer" }
  | { type: "quote" }
  | { type: "quoted"; quote: Q }
  | { type: "publish" }
  | { type: "requoted"; quote: Q; change: QuoteChange | null }
  | { type: "sent"; txHash: Hex }
  /** The wallet's own record says the transaction went elsewhere, or not as prepared. */
  | { type: "elsewhere"; failure: PublishFailure; session: WalletSession }
  | { type: "locate" }
  | { type: "found-on-chain" }
  | { type: "not-on-chain"; failure: PublishFailure }
  | { type: "check" }
  | { type: "confirmed"; confirmation: C }
  | { type: "failed"; failure: PublishFailure }
  | {
      type: "restore";
      flow: PublishFlow<Q, C>;
      session: Sender;
      quote: Q;
      txHash: Hex;
    }
  | { type: "reset" };

const IDLE: { status: "idle" } = { status: "idle" };

/**
 * Whether the publish can be dropped and another one started. Never while the wallet holds the
 * transaction or it has no receipt yet: forgetting it would invite sending it twice. A transaction
 * the wallet reported sending elsewhere is held the same way until X Layer says it does not know it.
 */
export function canStartOver<Q, C>(state: PublishState<Q, C>): boolean {
  switch (state.status) {
    case "awaiting-signature":
    case "pending":
    case "confirming":
    case "locating":
      return false;
    case "done":
      return !state.flow.isUnresolved(state.confirmation);
    case "error":
      switch (state.resume.step) {
        case "confirm":
          return false;
        case "elsewhere":
          return state.resume.absent;
        default:
          return true;
      }
    default:
      return true;
  }
}

/** Where a failure in this state picks up again, or null when nothing in it can fail. */
function resumeFrom<Q, C>(state: PublishState<Q, C>): Resume<Q> | null {
  switch (state.status) {
    case "connecting":
      return { step: "wallet", wallets: state.wallets, wallet: state.wallet };
    case "switching-chain":
      return {
        step: "wallet",
        wallets: state.wallets,
        wallet: state.session.wallet,
      };
    case "quoting":
      return { step: "quote", session: state.session };
    case "requoting":
    case "awaiting-signature":
      return { step: "sign", session: state.session, quote: state.quote };
    case "pending":
    case "confirming":
      return {
        step: "confirm",
        session: state.session,
        quote: state.quote,
        txHash: state.txHash,
      };
    case "locating":
      return {
        step: "elsewhere",
        session: state.session,
        quote: state.quote,
        txHash: state.txHash,
        absent: false,
      };
    default:
      return null;
  }
}

/** The wallets a connect may choose from, or null when this state takes no connect. */
function walletsToConnect<Q, C>(
  state: PublishState<Q, C>,
): readonly WalletInfo[] | null {
  if (state.status === "picking-wallet") return state.wallets;
  if (state.status === "error" && state.resume.step === "wallet") {
    return state.resume.wallets;
  }
  return null;
}

/**
 * The publish state machine. An event that does not apply to the current state returns that
 * same state object, so a caller can tell a transition from a refusal by identity.
 */
export function publishReducer<Q, C>(
  state: PublishState<Q, C>,
  event: PublishEvent<Q, C>,
): PublishState<Q, C> {
  switch (event.type) {
    case "start":
      return canStartOver(state)
        ? { status: "picking-wallet", flow: event.flow, wallets: null }
        : state;
    case "wallets-found":
      return state.status === "picking-wallet" && state.wallets === null
        ? { ...state, wallets: event.wallets }
        : state;
    case "look-again":
      if (state.status === "picking-wallet" && state.wallets !== null) {
        return { ...state, wallets: null };
      }
      if (state.status === "error" && state.resume.step === "wallet") {
        return { status: "picking-wallet", flow: state.flow, wallets: null };
      }
      return state;
    case "connect": {
      const wallets = walletsToConnect(state);
      if (wallets === null || state.status === "idle") return state;
      return {
        status: "connecting",
        flow: state.flow,
        wallets,
        wallet: event.wallet,
        preselected: event.preselected ?? false,
      };
    }
    case "connected":
      return state.status === "connecting"
        ? {
            status: "switching-chain",
            flow: state.flow,
            wallets: state.wallets,
            session: { wallet: state.wallet, account: event.account },
            preselected: state.preselected,
          }
        : state;
    case "on-x-layer":
      return state.status === "switching-chain"
        ? { status: "quoting", flow: state.flow, session: state.session }
        : state;
    case "quote":
      if (state.status === "reviewing") {
        return { status: "quoting", flow: state.flow, session: state.session };
      }
      if (state.status === "error" && state.resume.step === "quote") {
        return {
          status: "quoting",
          flow: state.flow,
          session: state.resume.session,
        };
      }
      return state;
    case "quoted":
      return state.status === "quoting"
        ? {
            status: "reviewing",
            flow: state.flow,
            session: state.session,
            quote: event.quote,
            change: null,
          }
        : state;
    case "publish":
      if (state.status === "reviewing") {
        return {
          status: "requoting",
          flow: state.flow,
          session: state.session,
          quote: state.quote,
        };
      }
      if (state.status === "error" && state.resume.step === "sign") {
        return {
          status: "requoting",
          flow: state.flow,
          session: state.resume.session,
          quote: state.resume.quote,
        };
      }
      return state;
    case "requoted":
      if (state.status !== "requoting") return state;
      return event.change === null
        ? {
            status: "awaiting-signature",
            flow: state.flow,
            session: state.session,
            quote: event.quote,
          }
        : {
            status: "reviewing",
            flow: state.flow,
            session: state.session,
            quote: event.quote,
            change: event.change,
          };
    case "sent":
      return state.status === "awaiting-signature"
        ? {
            status: "pending",
            flow: state.flow,
            session: state.session,
            quote: state.quote,
            txHash: event.txHash,
          }
        : state;
    case "elsewhere":
      return (state.status === "pending" || state.status === "confirming") &&
        event.failure.txHash === state.txHash
        ? {
            status: "error",
            flow: state.flow,
            failure: event.failure,
            resume: {
              step: "elsewhere",
              session: event.session,
              quote: state.quote,
              txHash: state.txHash,
              absent: false,
            },
          }
        : state;
    case "locate":
      return state.status === "error" && state.resume.step === "elsewhere"
        ? {
            status: "locating",
            flow: state.flow,
            session: state.resume.session,
            quote: state.resume.quote,
            txHash: state.resume.txHash,
            failure: state.failure,
          }
        : state;
    case "found-on-chain":
      return state.status === "locating"
        ? {
            status: "confirming",
            flow: state.flow,
            session: state.session,
            quote: state.quote,
            txHash: state.txHash,
            last: null,
          }
        : state;
    case "not-on-chain":
      return state.status === "locating"
        ? {
            status: "error",
            flow: state.flow,
            failure: event.failure,
            resume: {
              step: "elsewhere",
              session: state.session,
              quote: state.quote,
              txHash: state.txHash,
              absent: true,
            },
          }
        : state;
    case "check":
      switch (state.status) {
        case "pending":
          return { ...state, status: "confirming", last: null };
        case "done":
          return {
            status: "confirming",
            flow: state.flow,
            session: state.session,
            quote: state.quote,
            txHash: state.txHash,
            last: state.confirmation,
          };
        case "error":
          return state.resume.step === "confirm"
            ? {
                status: "confirming",
                flow: state.flow,
                session: state.resume.session,
                quote: state.resume.quote,
                txHash: state.resume.txHash,
                last: null,
              }
            : state;
        default:
          return state;
      }
    case "confirmed":
      return state.status === "confirming"
        ? {
            status: "done",
            flow: state.flow,
            session: state.session,
            quote: state.quote,
            txHash: state.txHash,
            confirmation: event.confirmation,
          }
        : state;
    case "failed": {
      const resume = resumeFrom(state);
      if (resume === null || state.status === "idle") return state;
      return {
        status: "error",
        flow: state.flow,
        failure: event.failure,
        resume,
      };
    }
    case "restore":
      return state.status === "idle"
        ? {
            status: "confirming",
            flow: event.flow,
            session: event.session,
            quote: event.quote,
            txHash: event.txHash,
            last: null,
          }
        : state;
    case "reset":
      return state.status !== "idle" && canStartOver(state) ? IDLE : state;
  }
}

/** The machine behind the hook: its state can be read and moved between renders. */
interface Machine<Q, C> {
  get(): PublishState<Q, C>;
  /** Applies the event; false when the current state refused it. */
  send(event: PublishEvent<Q, C>): boolean;
  subscribe(listener: () => void): () => void;
}

function createMachine<Q, C>(): Machine<Q, C> {
  let state: PublishState<Q, C> = IDLE;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    send(event) {
      const next = publishReducer(state, event);
      if (next === state) return false;
      state = next;
      for (const listener of listeners) listener();
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** How long wallets get to announce themselves (EIP-6963); they usually answer at once. */
const WALLET_DISCOVERY_MS = 500;

export interface PublishController<Q, C> {
  state: PublishState<Q, C>;
  /**
   * Starts a publish of `flow`. It looks for the page's browser wallets, or, given a wallet this
   * session already connected, connects that one again straight away.
   */
  start(flow: PublishFlow<Q, C>, wallet?: WalletInfo): void;
  /** Asks the page's wallets to announce themselves again. */
  lookAgain(): void;
  /** Connects the wallet, puts it on X Layer and quotes. */
  connect(wallet: WalletInfo): void;
  /** Takes the quote again, from the review or after a quote failed. */
  requote(): void;
  /** Quotes again, hands the transaction to the wallet and confirms what it did. */
  publish(): void;
  /** Checks the sent transaction again. */
  checkAgain(): void;
  /** Asks X Layer again about a transaction the wallet reported sending elsewhere. */
  locateAgain(): void;
  /** Stops waiting for X Layer. The transaction stays sent, and checking again picks it up. */
  stopChecking(): void;
  /** Drops a publish that has not reached the wallet, or a finished one. */
  cancel(): void;
  /** Picks up a transaction this browser sent before a reload, and checks it on X Layer. */
  restore(flow: PublishFlow<Q, C>, sent: SentTransaction<Q>): void;
}

function walletFailure(error: unknown): PublishFailure {
  const { code, message } = explainWalletError(error);
  return error instanceof WalletError && error.txHash !== undefined
    ? { code, message, txHash: error.txHash }
    : { code, message };
}

/** A fresh quote that still could not become a transaction, such as one that aged past its limit. */
function preparationFailure(error: unknown): PublishFailure {
  const detail = error instanceof Error ? ` ${error.message}` : "";
  return {
    code: "NOT_PREPARED",
    message: `GateQuest couldn't prepare the transaction, so your wallet wasn't asked to sign and nothing was sent.${detail}`,
  };
}

/** What the user is told once X Layer has said it does not know a transaction the wallet sent elsewhere. */
function absentFailure(
  reported: PublishFailure,
  lookup: TransactionLookup,
): PublishFailure {
  const place = placeOf(lookup.network);
  return {
    code: reported.code,
    message: `${place.charAt(0).toUpperCase()}${place.slice(1)} has no record of this transaction, so it did nothing there. Check your wallet's activity to see where it went before you send anything again.`,
    txHash: lookup.txHash,
  };
}

/**
 * The state of one publish and the handlers that move it on. A machine outside React's state
 * holds it, so two quick clicks can never start the same step twice: a handler goes on only when
 * its event actually moved the machine.
 */
export function usePublish<Q, C>(): PublishController<Q, C> {
  const [machine] = useState(createMachine<Q, C>);
  const state = useSyncExternalStore(
    machine.subscribe,
    machine.get,
    machine.get,
  );
  /** Bumped whenever a publish is dropped, so late answers for it are ignored. */
  const run = useRef(0);
  const inFlight = useRef<AbortController | null>(null);

  // Next keeps a visited route alive but hidden, and runs this cleanup. Reads stop there; they
  // come back as cancelled, so a returning user sees what to do next.
  useEffect(
    () => () => {
      inFlight.current?.abort();
    },
    [],
  );

  function nextSignal(): AbortSignal {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    return controller.signal;
  }

  /** Sends an event on behalf of the publish `token` belongs to, unless that publish was dropped. */
  function emit(token: number, event: PublishEvent<Q, C>): boolean {
    return run.current === token && machine.send(event);
  }

  function findWallets(token: number): void {
    void discoverWallets(window, WALLET_DISCOVERY_MS).then((wallets) =>
      emit(token, { type: "wallets-found", wallets }),
    );
  }

  function start(flow: PublishFlow<Q, C>, wallet?: WalletInfo): void {
    if (!machine.send({ type: "start", flow })) return;
    inFlight.current?.abort();
    run.current += 1;
    if (wallet === undefined) {
      findWallets(run.current);
      return;
    }
    machine.send({ type: "wallets-found", wallets: [wallet] });
    void connect(wallet, true);
  }

  function lookAgain(): void {
    if (machine.send({ type: "look-again" })) findWallets(run.current);
  }

  async function connect(
    wallet: WalletInfo,
    preselected = false,
  ): Promise<void> {
    if (!machine.send({ type: "connect", wallet, preselected })) return;
    const token = run.current;
    try {
      const account = await connectWallet(wallet.provider);
      if (!emit(token, { type: "connected", account })) return;
      await ensureXLayer(wallet.provider);
    } catch (error) {
      emit(token, { type: "failed", failure: walletFailure(error) });
      return;
    }
    if (emit(token, { type: "on-x-layer" })) await quote(token);
  }

  async function quote(token: number): Promise<void> {
    const current = machine.get();
    if (current.status !== "quoting") return;
    const { flow, session } = current;
    try {
      const quoted = await flow.quote(session.account, nextSignal());
      emit(token, { type: "quoted", quote: quoted });
    } catch (error) {
      emit(token, {
        type: "failed",
        failure: flow.explainFailure(error, "quote"),
      });
    }
  }

  function requote(): void {
    if (machine.send({ type: "quote" })) void quote(run.current);
  }

  async function publish(): Promise<void> {
    if (!machine.send({ type: "publish" })) return;
    const current = machine.get();
    if (current.status !== "requoting") return;
    const { flow, session, quote: reviewed } = current;
    const token = run.current;

    let fresh: Q;
    try {
      // The reviewed quote may be minutes old; the wallet only ever gets one taken just now.
      fresh = await flow.quote(session.account, nextSignal());
    } catch (error) {
      emit(token, {
        type: "failed",
        failure: flow.explainFailure(error, "quote"),
      });
      return;
    }
    const change = flow.changeSince(reviewed, fresh);
    if (!emit(token, { type: "requoted", quote: fresh, change })) return;
    if (change !== null) return;

    // From here on nothing checks `run`: the machine lets nothing drop this publish while the
    // wallet holds its transaction, and a hash the wallet returns must never be lost.
    let transaction: PreparedTransaction;
    try {
      transaction = flow.transaction(fresh);
    } catch (error) {
      machine.send({ type: "failed", failure: preparationFailure(error) });
      return;
    }
    let txHash: Hex;
    try {
      txHash = await sendPreparedTransaction(
        session.wallet.provider,
        transaction,
      );
    } catch (error) {
      machine.send({ type: "failed", failure: walletFailure(error) });
      return;
    }
    // The hash goes on screen and into storage before the wallet is asked anything else, so a
    // wallet that is slow to answer, or a reload, can never hide a transaction that was sent.
    machine.send({ type: "sent", txHash });
    flow.recorder?.sent(txHash, fresh, session.account);
    void followUp(session, txHash, transaction);
    await checkAgain();
  }

  /**
   * Asks the wallet where it sent the transaction while X Layer is checked. Only a record that
   * names another chain, or another call, stops the check, and then X Layer is asked about the
   * hash before anything can be sent again.
   */
  async function followUp(
    session: WalletSession,
    txHash: Hex,
    transaction: PreparedTransaction,
  ): Promise<void> {
    const error = sentCheckError(
      await checkSentTransaction(session.wallet.provider, txHash, transaction),
      txHash,
    );
    if (error === null) return;
    if (
      !machine.send({
        type: "elsewhere",
        failure: walletFailure(error),
        session,
      })
    ) {
      return;
    }
    await locateAgain();
  }

  async function locateAgain(): Promise<void> {
    if (!machine.send({ type: "locate" })) return;
    const current = machine.get();
    if (current.status !== "locating") return;
    const { flow, txHash, failure } = current;
    let lookup: TransactionLookup;
    try {
      lookup = await flow.locate(txHash, nextSignal());
    } catch (error) {
      machine.send({
        type: "failed",
        failure: { ...flow.explainFailure(error, "confirm"), txHash },
      });
      return;
    }
    if (!lookup.found) {
      if (
        machine.send({
          type: "not-on-chain",
          failure: absentFailure(failure, lookup),
        })
      ) {
        flow.recorder?.absent(txHash);
      }
      return;
    }
    if (machine.send({ type: "found-on-chain" })) await runConfirm();
  }

  async function checkAgain(): Promise<void> {
    if (machine.send({ type: "check" })) await runConfirm();
  }

  /** Confirms the transaction the machine is confirming now. */
  async function runConfirm(): Promise<void> {
    const current = machine.get();
    if (current.status !== "confirming") return;
    const { flow, quote: sentQuote, txHash } = current;
    try {
      const confirmation = await flow.confirm(txHash, sentQuote, nextSignal());
      if (machine.send({ type: "confirmed", confirmation })) {
        flow.recorder?.confirmed(txHash, confirmation);
      }
    } catch (error) {
      machine.send({
        type: "failed",
        failure: { ...flow.explainFailure(error, "confirm"), txHash },
      });
    }
  }

  function stopChecking(): void {
    if (machine.get().status === "confirming") inFlight.current?.abort();
  }

  function cancel(): void {
    if (!machine.send({ type: "reset" })) return;
    run.current += 1;
    inFlight.current?.abort();
  }

  function restore(flow: PublishFlow<Q, C>, sent: SentTransaction<Q>): void {
    if (
      !machine.send({
        type: "restore",
        flow,
        session: { wallet: null, account: sent.from },
        quote: sent.quote,
        txHash: sent.txHash,
      })
    ) {
      return;
    }
    void runConfirm();
  }

  return {
    state,
    start,
    lookAgain,
    connect: (wallet) => {
      void connect(wallet);
    },
    requote,
    publish: () => {
      void publish();
    },
    checkAgain: () => {
      void checkAgain();
    },
    locateAgain: () => {
      void locateAgain();
    },
    stopChecking,
    cancel,
    restore,
  };
}
