import type { Address, Hex } from "@gatequest/tapeout";
import { describe, expect, it } from "vitest";
import {
  canStartOver,
  type PublishEvent,
  type PublishFlow,
  type PublishState,
  publishReducer,
  type WalletSession,
} from "./use-publish";
import type { WalletInfo } from "./wallet";

interface StubQuote {
  id: string;
}

interface StubConfirmation {
  status: "PENDING" | "PUBLISHED";
}

type State = PublishState<StubQuote, StubConfirmation>;
type Event = PublishEvent<StubQuote, StubConfirmation>;

const FLOW: PublishFlow<StubQuote, StubConfirmation> = {
  quote: () => Promise.reject(new Error("not used by the reducer")),
  changeSince: () => null,
  transaction: () => {
    throw new Error("not used by the reducer");
  },
  confirm: () => Promise.reject(new Error("not used by the reducer")),
  isUnresolved: (confirmation) => confirmation.status === "PENDING",
  locate: () => Promise.reject(new Error("not used by the reducer")),
  explainFailure: () => ({ code: "UNKNOWN", message: "not used" }),
};

const PROVIDER = { request: () => Promise.resolve(null) };

const WALLET_ONE: WalletInfo = {
  uuid: "6c1f6d38-5e4b-4b8e-9d55-0d2a3c1e7f01",
  name: "Wallet One",
  icon: "data:image/png;base64,iVBORw0KGgo=",
  rdns: "com.example.one",
  provider: PROVIDER,
};

const WALLET_TWO: WalletInfo = {
  uuid: "0b9e3a52-7d1c-4f2e-8a6b-5c4d3e2f1a02",
  name: "Wallet Two",
  icon: "data:image/png;base64,iVBORw0KGgo=",
  rdns: "com.example.two",
  provider: PROVIDER,
};

/** Author A of the fork rehearsal (write-path-verification.md, check a-1). */
const ACCOUNT: Address = "0xDE0Dd3A349628b6337d6C42C653498ef24622455";
const TX_HASH: Hex =
  "0x407402bee88c4663f64ea2c4c3184277c381f32546c4bceaabc8a31776b49210";
const SESSION: WalletSession = { wallet: WALLET_ONE, account: ACCOUNT };
const REVIEWED: StubQuote = { id: "reviewed" };
const FRESH: StubQuote = { id: "fresh" };

function run(events: readonly Event[], from: State = { status: "idle" }) {
  return events.reduce<State>(publishReducer, from);
}

const TO_REVIEW: readonly Event[] = [
  { type: "start", flow: FLOW },
  { type: "wallets-found", wallets: [WALLET_ONE, WALLET_TWO] },
  { type: "connect", wallet: WALLET_ONE },
  { type: "connected", account: ACCOUNT },
  { type: "on-x-layer" },
  { type: "quoted", quote: REVIEWED },
];

const TO_SIGNATURE: readonly Event[] = [
  ...TO_REVIEW,
  { type: "publish" },
  { type: "requoted", quote: FRESH, change: null },
];

const TO_CONFIRMING: readonly Event[] = [
  ...TO_SIGNATURE,
  { type: "sent", txHash: TX_HASH },
  { type: "check" },
];

describe("publishReducer: the way to the wallet", () => {
  it("starts by looking for wallets", () => {
    // #given
    const idle: State = { status: "idle" };
    // #when
    const state = publishReducer(idle, { type: "start", flow: FLOW });
    // #then
    expect(state).toEqual({
      status: "picking-wallet",
      flow: FLOW,
      wallets: null,
    });
  });

  it("refuses a connect while the page is still looking for wallets", () => {
    // #given
    const looking = run([{ type: "start", flow: FLOW }]);
    // #when
    const state = publishReducer(looking, {
      type: "connect",
      wallet: WALLET_ONE,
    });
    // #then
    expect(state).toBe(looking);
  });

  it("keeps the first list of wallets the page found", () => {
    // #given
    const found = run([
      { type: "start", flow: FLOW },
      { type: "wallets-found", wallets: [WALLET_ONE] },
    ]);
    // #when
    const state = publishReducer(found, {
      type: "wallets-found",
      wallets: [WALLET_TWO],
    });
    // #then
    expect(state).toBe(found);
  });

  it("marks a wallet the user picked as not preselected", () => {
    // #given
    const events = TO_REVIEW.slice(0, 3);
    // #when
    const state = run(events);
    // #then
    expect(state).toMatchObject({ status: "connecting", preselected: false });
  });

  it("keeps a wallet the session already connected marked as preselected until it is on X Layer", () => {
    // #given
    const events: readonly Event[] = [
      { type: "start", flow: FLOW },
      { type: "wallets-found", wallets: [WALLET_ONE] },
      { type: "connect", wallet: WALLET_ONE, preselected: true },
      { type: "connected", account: ACCOUNT },
    ];
    // #when
    const state = run(events);
    // #then
    expect(state).toMatchObject({
      status: "switching-chain",
      preselected: true,
    });
  });

  it("connects, puts the wallet on X Layer and quotes for the shared account", () => {
    // #given
    const events = TO_REVIEW.slice(0, 5);
    // #when
    const state = run(events);
    // #then
    expect(state).toEqual({ status: "quoting", flow: FLOW, session: SESSION });
  });

  it("shows the first quote for review with nothing changed", () => {
    // #given
    const events = TO_REVIEW;
    // #when
    const state = run(events);
    // #then
    expect(state).toEqual({
      status: "reviewing",
      flow: FLOW,
      session: SESSION,
      quote: REVIEWED,
      change: null,
    });
  });

  it("quotes again before the wallet prompt, keeping the reviewed quote on screen", () => {
    // #given
    const reviewing = run(TO_REVIEW);
    // #when
    const state = publishReducer(reviewing, { type: "publish" });
    // #then
    expect(state).toMatchObject({ status: "requoting", quote: REVIEWED });
  });

  it("hands the fresh quote to the wallet when nothing the user agreed to changed", () => {
    // #given
    const events = TO_SIGNATURE;
    // #when
    const state = run(events);
    // #then
    expect(state).toMatchObject({
      status: "awaiting-signature",
      quote: FRESH,
    });
  });

  it("goes back to the review when the fresh quote changed what the user agreed to", () => {
    // #given
    const requoting = run([...TO_REVIEW, { type: "publish" }]);
    const change = {
      kind: "changed",
      message: "The publishing fee changed.",
    } as const;
    // #when
    const state = publishReducer(requoting, {
      type: "requoted",
      quote: FRESH,
      change,
    });
    // #then
    expect(state).toMatchObject({
      status: "reviewing",
      quote: FRESH,
      change,
    });
  });

  it("goes back to the review when the fresh quote is blocked", () => {
    // #given
    const requoting = run([...TO_REVIEW, { type: "publish" }]);
    // #when
    const state = publishReducer(requoting, {
      type: "requoted",
      quote: FRESH,
      change: { kind: "blocked" },
    });
    // #then
    expect(state).toMatchObject({
      status: "reviewing",
      change: { kind: "blocked" },
    });
  });

  it("refreshes a review by quoting again", () => {
    // #given
    const reviewing = run(TO_REVIEW);
    // #when
    const state = publishReducer(reviewing, { type: "quote" });
    // #then
    expect(state).toEqual({ status: "quoting", flow: FLOW, session: SESSION });
  });
});

describe("publishReducer: after the wallet answers", () => {
  it("keeps the hash the wallet returned and confirms it", () => {
    // #given
    const awaiting = run(TO_SIGNATURE);
    // #when
    const pending = publishReducer(awaiting, {
      type: "sent",
      txHash: TX_HASH,
    });
    const confirming = publishReducer(pending, { type: "check" });
    // #then
    expect(pending).toMatchObject({ status: "pending", txHash: TX_HASH });
    expect(confirming).toMatchObject({
      status: "confirming",
      txHash: TX_HASH,
      quote: FRESH,
      last: null,
    });
  });

  it("finishes with the confirmation", () => {
    // #given
    const confirming = run(TO_CONFIRMING);
    // #when
    const state = publishReducer(confirming, {
      type: "confirmed",
      confirmation: { status: "PUBLISHED" },
    });
    // #then
    expect(state).toMatchObject({
      status: "done",
      txHash: TX_HASH,
      confirmation: { status: "PUBLISHED" },
    });
    expect(canStartOver(state)).toBe(true);
  });

  it("checks a pending transaction again, showing the last answer meanwhile", () => {
    // #given
    const waiting = run([
      ...TO_CONFIRMING,
      { type: "confirmed", confirmation: { status: "PENDING" } },
    ]);
    // #when
    const state = publishReducer(waiting, { type: "check" });
    // #then
    expect(state).toMatchObject({
      status: "confirming",
      txHash: TX_HASH,
      last: { status: "PENDING" },
    });
  });
});

describe("publishReducer: failures and where they pick up", () => {
  it("lets the user pick a wallet again after a connect failed", () => {
    // #given
    const connecting = run(TO_REVIEW.slice(0, 3));
    const failure = { code: "USER_REJECTED", message: "Declined." };
    // #when
    const failed = publishReducer(connecting, { type: "failed", failure });
    const other = publishReducer(failed, {
      type: "connect",
      wallet: WALLET_TWO,
    });
    const lookAgain = publishReducer(failed, { type: "look-again" });
    // #then
    expect(failed).toEqual({
      status: "error",
      flow: FLOW,
      failure,
      resume: {
        step: "wallet",
        wallets: [WALLET_ONE, WALLET_TWO],
        wallet: WALLET_ONE,
      },
    });
    expect(other).toMatchObject({ status: "connecting", wallet: WALLET_TWO });
    expect(lookAgain).toEqual({
      status: "picking-wallet",
      flow: FLOW,
      wallets: null,
    });
  });

  it("resumes a failed switch to X Layer from the same wallet", () => {
    // #given
    const switching = run(TO_REVIEW.slice(0, 4));
    // #when
    const state = publishReducer(switching, {
      type: "failed",
      failure: { code: "WRONG_CHAIN", message: "Not on X Layer." },
    });
    // #then
    expect(state).toMatchObject({
      status: "error",
      resume: { step: "wallet", wallet: WALLET_ONE },
    });
  });

  it("quotes again after a quote failed", () => {
    // #given
    const quoting = run(TO_REVIEW.slice(0, 5));
    const failed = publishReducer(quoting, {
      type: "failed",
      failure: { code: "RPC_TIMEOUT", message: "No answer." },
    });
    // #when
    const state = publishReducer(failed, { type: "quote" });
    // #then
    expect(failed).toMatchObject({
      status: "error",
      resume: { step: "quote", session: SESSION },
    });
    expect(state).toEqual({ status: "quoting", flow: FLOW, session: SESSION });
  });

  it("publishes again from the quote it showed after the wallet declined", () => {
    // #given
    const awaiting = run(TO_SIGNATURE);
    const failed = publishReducer(awaiting, {
      type: "failed",
      failure: { code: "USER_REJECTED", message: "Declined." },
    });
    // #when
    const state = publishReducer(failed, { type: "publish" });
    // #then
    expect(failed).toMatchObject({
      status: "error",
      resume: { step: "sign", quote: FRESH },
    });
    expect(state).toMatchObject({ status: "requoting", quote: FRESH });
  });

  it("keeps the hash, and offers nothing new, when the wallet reports sending it elsewhere", () => {
    // #given
    const confirming = run(TO_CONFIRMING);
    const failure = {
      code: "SENT_ON_OTHER_CHAIN",
      message: "Sent on another network.",
      txHash: TX_HASH,
    };
    // #when
    const state = publishReducer(confirming, {
      type: "elsewhere",
      failure,
      session: SESSION,
    });
    // #then
    expect(state).toMatchObject({
      status: "error",
      failure: { txHash: TX_HASH },
      resume: { step: "elsewhere", txHash: TX_HASH, absent: false },
    });
    expect(canStartOver(state)).toBe(false);
    expect(publishReducer(state, { type: "publish" })).toBe(state);
  });

  it("ignores a wallet report about another hash than the one it is confirming", () => {
    // #given
    const confirming = run(TO_CONFIRMING);
    // #when
    const state = publishReducer(confirming, {
      type: "elsewhere",
      failure: {
        code: "SENT_ALTERED",
        message: "Changed.",
        txHash: `0x${"ab".repeat(32)}`,
      },
      session: SESSION,
    });
    // #then
    expect(state).toBe(confirming);
  });

  it("confirms on X Layer when it knows a transaction the wallet reported sending elsewhere", () => {
    // #given
    const elsewhere = publishReducer(run(TO_CONFIRMING), {
      type: "elsewhere",
      failure: { code: "SENT_ALTERED", message: "Changed.", txHash: TX_HASH },
      session: SESSION,
    });
    // #when
    const locating = publishReducer(elsewhere, { type: "locate" });
    const state = publishReducer(locating, { type: "found-on-chain" });
    // #then
    expect(locating).toMatchObject({ status: "locating", txHash: TX_HASH });
    expect(canStartOver(locating)).toBe(false);
    expect(state).toMatchObject({
      status: "confirming",
      txHash: TX_HASH,
      last: null,
    });
  });

  it("lets the user start over only once X Layer says it has no record of the hash", () => {
    // #given
    const locating = publishReducer(
      publishReducer(run(TO_CONFIRMING), {
        type: "elsewhere",
        failure: {
          code: "SENT_ON_OTHER_CHAIN",
          message: "Sent on another network.",
          txHash: TX_HASH,
        },
        session: SESSION,
      }),
      { type: "locate" },
    );
    const absent = {
      code: "SENT_ON_OTHER_CHAIN",
      message: "X Layer has no record of this transaction.",
      txHash: TX_HASH,
    };
    // #when
    const state = publishReducer(locating, {
      type: "not-on-chain",
      failure: absent,
    });
    // #then
    expect(state).toMatchObject({
      status: "error",
      failure: absent,
      resume: { step: "elsewhere", absent: true },
    });
    expect(canStartOver(state)).toBe(true);
  });

  it("keeps blocking a start over when X Layer couldn't be asked about the hash", () => {
    // #given
    const locating = publishReducer(
      publishReducer(run(TO_CONFIRMING), {
        type: "elsewhere",
        failure: {
          code: "SENT_ON_OTHER_CHAIN",
          message: "Sent on another network.",
          txHash: TX_HASH,
        },
        session: SESSION,
      }),
      { type: "locate" },
    );
    // #when
    const state = publishReducer(locating, {
      type: "failed",
      failure: { code: "RPC_TIMEOUT", message: "No answer.", txHash: TX_HASH },
    });
    // #then
    expect(state).toMatchObject({
      status: "error",
      resume: { step: "elsewhere", absent: false },
    });
    expect(canStartOver(state)).toBe(false);
  });

  it("checks again after a confirmation failed, and never forgets the hash", () => {
    // #given
    const confirming = run(TO_CONFIRMING);
    const failed = publishReducer(confirming, {
      type: "failed",
      failure: {
        code: "UNKNOWN",
        message: "Could not check.",
        txHash: TX_HASH,
      },
    });
    // #when
    const state = publishReducer(failed, { type: "check" });
    // #then
    expect(failed).toMatchObject({
      status: "error",
      resume: { step: "confirm", txHash: TX_HASH },
    });
    expect(state).toMatchObject({ status: "confirming", txHash: TX_HASH });
  });

  it("ignores a failure in a state where nothing was running", () => {
    // #given
    const reviewing = run(TO_REVIEW);
    // #when
    const state = publishReducer(reviewing, {
      type: "failed",
      failure: { code: "UNKNOWN", message: "Late." },
    });
    // #then
    expect(state).toBe(reviewing);
  });
});

describe("publishReducer: picking up a transaction after a reload", () => {
  it("confirms a transaction this browser sent, with no wallet connected", () => {
    // #given
    const idle: State = { status: "idle" };
    // #when
    const state = publishReducer(idle, {
      type: "restore",
      flow: FLOW,
      session: { wallet: null, account: ACCOUNT },
      quote: FRESH,
      txHash: TX_HASH,
    });
    // #then
    expect(state).toEqual({
      status: "confirming",
      flow: FLOW,
      session: { wallet: null, account: ACCOUNT },
      quote: FRESH,
      txHash: TX_HASH,
      last: null,
    });
    expect(canStartOver(state)).toBe(false);
  });

  it("never replaces a publish under way with one picked up from storage", () => {
    // #given
    const reviewing = run(TO_REVIEW);
    // #when
    const state = publishReducer(reviewing, {
      type: "restore",
      flow: FLOW,
      session: { wallet: null, account: ACCOUNT },
      quote: FRESH,
      txHash: TX_HASH,
    });
    // #then
    expect(state).toBe(reviewing);
  });
});

describe("publishReducer: aborting", () => {
  it("drops a publish that has not reached the wallet", () => {
    // #given
    const reviewing = run(TO_REVIEW);
    // #when
    const state = publishReducer(reviewing, { type: "reset" });
    // #then
    expect(state).toEqual({ status: "idle" });
  });

  it("refuses to drop or restart a publish while the wallet holds the transaction", () => {
    // #given
    const awaiting = run(TO_SIGNATURE);
    // #when
    const reset = publishReducer(awaiting, { type: "reset" });
    const restart = publishReducer(awaiting, { type: "start", flow: FLOW });
    // #then
    expect(reset).toBe(awaiting);
    expect(restart).toBe(awaiting);
  });

  it("refuses to drop a sent transaction until it has a receipt", () => {
    // #given
    const pending = run([...TO_SIGNATURE, { type: "sent", txHash: TX_HASH }]);
    const confirming = run(TO_CONFIRMING);
    const waiting = run([
      ...TO_CONFIRMING,
      { type: "confirmed", confirmation: { status: "PENDING" } },
    ]);
    const failed = publishReducer(confirming, {
      type: "failed",
      failure: { code: "UNKNOWN", message: "Could not check." },
    });
    // #when
    const states = [pending, confirming, waiting, failed];
    // #then
    for (const state of states) {
      expect(canStartOver(state)).toBe(false);
      expect(publishReducer(state, { type: "reset" })).toBe(state);
      expect(publishReducer(state, { type: "start", flow: FLOW })).toBe(state);
    }
  });

  it("starts over with another wallet from the review", () => {
    // #given
    const reviewing = run(TO_REVIEW);
    // #when
    const state = publishReducer(reviewing, { type: "start", flow: FLOW });
    // #then
    expect(state).toEqual({
      status: "picking-wallet",
      flow: FLOW,
      wallets: null,
    });
  });

  it("ignores answers that belong to another step", () => {
    // #given
    const reviewing = run(TO_REVIEW);
    const late: readonly Event[] = [
      { type: "connected", account: ACCOUNT },
      { type: "on-x-layer" },
      { type: "quoted", quote: FRESH },
      { type: "requoted", quote: FRESH, change: null },
      { type: "sent", txHash: TX_HASH },
      { type: "confirmed", confirmation: { status: "PUBLISHED" } },
      { type: "wallets-found", wallets: [WALLET_TWO] },
    ];
    // #when
    const states = late.map((event) => publishReducer(reviewing, event));
    // #then
    for (const state of states) expect(state).toBe(reviewing);
  });
});
