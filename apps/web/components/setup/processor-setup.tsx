"use client";

import {
  FALLBACK_SEED_HOST,
  GATEQUEST_PROCESSOR,
  MISSIONS,
} from "@gatequest/content";
import {
  type Address,
  type CreatedProcessor,
  type CreateProcessorQuote,
  type Hex,
  type MintConfirmation,
  type MintQuote,
  type ProcessorConfirmation,
  X_LAYER,
} from "@gatequest/tapeout";
import {
  Fragment,
  type ReactElement,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useRef,
} from "react";
import { Fact, Facts } from "@/components/publish/facts";
import { FlowSteps, ForkBanner } from "@/components/publish/flow-steps";
import { placeOf } from "@/components/publish/publish-copy";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { HexValue } from "@/components/ui/hex-value";
import { Notice } from "@/components/ui/notice";
import { Panel } from "@/components/ui/panel";
import { browserStore } from "@/lib/draft-storage";
import { formatBlock } from "@/lib/machine-state";
import { formatGas } from "@/lib/okb";
import {
  createProcessorFlow,
  GATEQUEST_TERMS,
  mintNandFlow,
  sentMint,
  sentProcessorCreation,
} from "@/lib/processor-flows";
import { PUBLISH_NETWORK, PUBLISH_RPC } from "@/lib/publish-config";
import { type PublishController, usePublish } from "@/lib/use-publish";
import {
  CREATE_ANNOUNCER,
  CreateResult,
  CreateReview,
  MINT_ANNOUNCER,
  MintResult,
  MintReview,
} from "./processor-steps";

/** RPC options for every quote and confirmation here; null when the build's setting is malformed. */
const RPC = PUBLISH_RPC.ok ? PUBLISH_RPC.value : null;
const RPC_PROBLEM = PUBLISH_RPC.ok ? null : PUBLISH_RPC.problem;

/** The parents the missions seed, by the key pin-seeds takes. */
const SEEDED_KEYS = MISSIONS.flatMap((mission) =>
  mission.seeded ? [{ key: mission.seeded.compositionKey, mission }] : [],
);

const HASH_OR_PLACEHOLDER = /^(0x[0-9a-fA-F]{64}|<transaction hash>)$/;

type CreateFlow = PublishController<
  CreateProcessorQuote,
  ProcessorConfirmation
>;
type MintFlow = PublishController<MintQuote, MintConfirmation>;

/**
 * A shell command, broken only where it can be: between words, or anywhere inside a hash. Flags
 * and keys such as press-interlock stay whole, and the placeholder reads as one token.
 */
function Command({
  text,
  label,
}: {
  text: string;
  label: string;
}): ReactElement {
  const words = text.split(" ");
  return (
    <div className="flex items-start gap-2 rounded-control border border-rule bg-tray px-3 py-2">
      <code className="min-w-0 flex-1 font-mono text-meta text-ink">
        {words.map((word, index) => (
          <Fragment key={`${index}:${word}`}>
            {index > 0 ? " " : null}
            <span
              className={
                HASH_OR_PLACEHOLDER.test(word) && word.startsWith("0x")
                  ? "break-all"
                  : "whitespace-nowrap"
              }
            >
              {word}
            </span>
          </Fragment>
        ))}
      </code>
      <CopyButton value={text} label={label} />
    </div>
  );
}

const PLACEHOLDER = "<transaction hash>";

/** What to run once the processor exists, in the order it has to happen. */
function PinSteps({ createTx }: { createTx: Hex }): ReactElement {
  return (
    <section aria-labelledby="pin-steps" className="space-y-3">
      <h2 id="pin-steps" className="text-h3">
        Pin the results
      </h2>
      <ol className="list-decimal space-y-4 pl-5 marker:text-graphite">
        <li className="space-y-2">
          <p>
            Pin the processor, so GateQuest's missions publish to it. The script
            reads the transaction back from X Layer and checks it before it
            writes anything. Run it once the transaction is 10 blocks deep. The
            script tells you if it isn't yet.
          </p>
          <Command
            text={`pnpm --filter @gatequest/content pin-seeds --processor-tx ${createTx}`}
            label="pin command"
          />
        </li>
        <li>
          <p>
            Build and deploy GateQuest again, so the pinned processor ships.
          </p>
        </li>
        <li className="space-y-2">
          <p>
            Publish each mission's parent circuit from its workshop with your
            wallet, then pin it with that tape-out's transaction hash:
          </p>
          {SEEDED_KEYS.map(({ key, mission }) => (
            <div key={key} className="space-y-1">
              <p className="text-meta text-graphite">{mission.title}</p>
              <Command
                text={`pnpm --filter @gatequest/content pin-seeds --tapeout-tx ${PLACEHOLDER} --key ${key}`}
                label={`pin command for ${mission.title}`}
              />
            </div>
          ))}
        </li>
      </ol>
    </section>
  );
}

/** Focuses the button that starts a flow again when the user cancelled that flow. */
function useFocusAfterCancel(): {
  cancelled: () => void;
  claim: (button: HTMLButtonElement | null) => void;
} {
  const pending = useRef(false);
  return {
    cancelled: () => {
      pending.current = true;
    },
    claim: (button) => {
      if (button === null || !pending.current) return;
      pending.current = false;
      button.focus();
    },
  };
}

function MintSection({
  mint,
  onStart,
}: {
  mint: MintFlow;
  onStart: () => void;
}): ReactElement {
  const focus = useFocusAfterCancel();
  return (
    <Panel title="Mint 1 NAND (optional)" bodyClassName="space-y-4">
      <p className="max-w-measure text-meta text-graphite">
        TapeOut's app reportedly lists an X Layer processor only once its supply
        cap is at least {formatGas(GATEQUEST_TERMS.supplyCap)} and at least 1
        transistor has been minted on it. That rule was read from TapeOut's
        client code, and GateQuest has not verified it. Publishing parent
        circuits from GateQuest needs no transistors either way.
      </p>
      {mint.state.status === "idle" ? (
        RPC ? (
          <Button ref={focus.claim} variant="primary" onClick={onStart}>
            Mint 1 NAND
          </Button>
        ) : null
      ) : (
        <FlowSteps
          publish={mint}
          network={PUBLISH_NETWORK}
          what="the mint"
          announcer={MINT_ANNOUNCER}
          onCancel={focus.cancelled}
          review={(cancel) => (
            <MintReview
              publish={mint}
              network={PUBLISH_NETWORK}
              cancel={cancel}
            />
          )}
          result={(state) => <MintResult state={state} publish={mint} />}
        />
      )}
    </Panel>
  );
}

/** The processor the create flow has made, while it is shown or being checked again. */
function createdProcessor(create: CreateFlow): CreatedProcessor | null {
  const { state } = create;
  const confirmation =
    state.status === "done"
      ? state.confirmation
      : state.status === "confirming"
        ? state.last
        : null;
  return confirmation !== null &&
    (confirmation.status === "PROCESSOR_VERIFIED" ||
      confirmation.status === "PROCESSOR_UNVERIFIED")
    ? confirmation
    : null;
}

function Lead({ children }: { children: ReactNode }): ReactElement {
  return <p className="max-w-measure text-graphite">{children}</p>;
}

/** The terms and costs of creating the processor, beside the page until it exists. */
function WhatCreatingDoes(): ReactElement {
  return (
    <section aria-labelledby="what-it-does" className="space-y-3">
      <h2 id="what-it-does" className="text-h3">
        What creating it does
      </h2>
      <ul className="list-disc space-y-2 pl-5 text-graphite marker:text-graphite">
        <li>
          It calls createCPU on the TapeOut factory with the name{" "}
          {GATEQUEST_TERMS.name}, the symbol {GATEQUEST_TERMS.symbol}, a supply
          of {formatGas(GATEQUEST_TERMS.supplyCap)} transistors and a mint price
          of 0.
        </li>
        <li>
          It costs the factory's deploy fee, which the quote reads live (0.0066
          OKB when GateQuest read it on 2026-10-18), plus gas: 718,000 to
          763,000 units in fork rehearsals, depending on the length of the name
          and story. The review allows 20% more than its estimate.
        </li>
        <li>
          Your wallet becomes the creator. Learners' parent circuits then go to
          this processor, and each one is credited to the wallet that taped it
          out.
        </li>
        <li>
          Nothing is sent until you approve the transaction in your wallet.
          GateQuest never sees your keys or seed phrase.
        </li>
      </ul>
      <h2 id="story" className="pt-3 text-h3">
        Its story
      </h2>
      <p className="text-graphite">“{GATEQUEST_TERMS.story}”</p>
    </section>
  );
}

/** What is left to do once the processor exists, beside the page until it is pinned. */
function WhatsNext({ onXLayer }: { onXLayer: boolean }): ReactElement {
  return (
    <section aria-labelledby="whats-next" className="space-y-3">
      <h2 id="whats-next" className="text-h3">
        What's next
      </h2>
      {onXLayer ? (
        <ol className="list-decimal space-y-2 pl-5 text-graphite marker:text-graphite">
          <li>Pin the processor with the command on this page.</li>
          <li>Build and deploy GateQuest again.</li>
          <li>Publish and pin each mission's parent circuit.</li>
          <li>Mint its first NAND if you want TapeOut's app to list it.</li>
        </ol>
      ) : (
        <p className="text-graphite">
          This processor exists only on the local fork, so nothing is pinned
          into GateQuest. You can mint its first NAND here to try the mint.
        </p>
      )}
    </section>
  );
}

/** The pinned processor's facts, beside the page in a build that has one. */
function PinnedFacts(): ReactElement | null {
  if (GATEQUEST_PROCESSOR === null) return null;
  return (
    <section aria-labelledby="pinned" className="space-y-3">
      <h2 id="pinned" className="text-h3">
        GateQuest's processor
      </h2>
      <Facts>
        <Fact term="Name">
          {GATEQUEST_PROCESSOR.name} ({GATEQUEST_PROCESSOR.symbol})
        </Fact>
        <Fact term="Processor">
          <HexValue
            value={GATEQUEST_PROCESSOR.cpu}
            label="processor address"
            href={X_LAYER.explorer.addressUrl(GATEQUEST_PROCESSOR.cpu)}
            size="sm"
          />
        </Fact>
        <Fact term="Transistors">
          <HexValue
            value={GATEQUEST_PROCESSOR.transistors}
            label="transistors contract address"
            href={X_LAYER.explorer.addressUrl(GATEQUEST_PROCESSOR.transistors)}
            size="sm"
          />
        </Fact>
        <Fact term="Created at block">
          <span className="font-mono">
            {formatBlock(BigInt(GATEQUEST_PROCESSOR.createdAtBlock))}
          </span>
        </Fact>
      </Facts>
    </section>
  );
}

/**
 * Creating GateQuest's own processor, once, from the user's wallet: what it does and costs, the
 * live quote, the transaction and its checks, then the commands that pin it into the app and the
 * optional first mint. A createCPU this browser sent is picked up again after a reload, and its
 * processor shown with its pin command, so the page never offers to create a second one.
 */
export function ProcessorSetup(): ReactElement {
  const create = usePublish<CreateProcessorQuote, ProcessorConfirmation>();
  // The mint's flow lives here, not in its panel, so checking the processor again never loses it.
  const mint = usePublish<MintQuote, MintConfirmation>();
  const createFocus = useFocusAfterCancel();
  const { state } = create;
  const created = createdProcessor(create);
  const createTx =
    state.status === "done" || state.status === "confirming"
      ? state.txHash
      : null;
  const transistors =
    GATEQUEST_PROCESSOR?.transistors ?? created?.transistors ?? null;
  const sessionWallet =
    state.status === "done" ? (state.session.wallet ?? undefined) : undefined;

  /**
   * A createCPU this browser sent before a reload is checked again on X Layer as the page shows,
   * before it offers anything. Next runs this again when it shows a hidden route.
   */
  const pickUpCreation = useEffectEvent((): void => {
    if (RPC === null || GATEQUEST_PROCESSOR !== null) return;
    const sent = sentProcessorCreation(browserStore("local"), PUBLISH_NETWORK);
    if (sent !== null) create.restore(createProcessorFlow(RPC), sent);
  });
  useEffect(() => {
    pickUpCreation();
  }, []);

  /** A mint sent to the processor's transistors contract is picked up once that contract is known. */
  const pickUpMint = useEffectEvent((address: Address): void => {
    if (RPC === null) return;
    const sent = sentMint(browserStore("local"), PUBLISH_NETWORK, address);
    if (sent !== null) mint.restore(mintNandFlow(address, RPC), sent);
  });
  useEffect(() => {
    if (transistors !== null) pickUpMint(transistors);
  }, [transistors]);

  const lead =
    GATEQUEST_PROCESSOR !== null
      ? "GateQuest's processor is pinned in this build. You can mint its first NAND here."
      : created !== null
        ? created.network === "x-layer"
          ? "Your wallet created GateQuest's processor. Pin it with the command below, then build and deploy GateQuest again."
          : "Your wallet created a processor on the local fork of X Layer, where nothing is pinned into GateQuest."
        : `Since TapeOut's factory upgrade, createCPU charges its deploy fee as 0.1 BEM, an ERC-20 token, instead of OKB, so a wallet needs BEM and an approval before this page can create GateQuest's own processor. Until one exists, GateQuest publishes seeded and learner circuits on X Layer CPU #0, OnlyTestXLayer (${FALLBACK_SEED_HOST.cpu}). This page creates the processor once, from your wallet, and checks on ${placeOf(PUBLISH_NETWORK)} what the transaction did.`;

  return (
    <div className="page-width py-10 md:py-14">
      <header className="space-y-4">
        <h1 className="text-h1 md:text-h1-lg">Set up GateQuest's processor</h1>
        <Lead>{lead}</Lead>
        <ForkBanner network={PUBLISH_NETWORK} />
      </header>

      <div className="mt-10 grid gap-8 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:gap-12">
        <div className="min-w-0 space-y-8">
          {GATEQUEST_PROCESSOR ? (
            <Notice tone="info" title="GateQuest's processor already exists">
              It was created at block{" "}
              {formatBlock(BigInt(GATEQUEST_PROCESSOR.createdAtBlock))} and is
              pinned in this build. Creating another would make a second
              processor, so this page doesn't offer it.
            </Notice>
          ) : (
            <Panel
              title="Create the processor"
              description="One createCPU call to the TapeOut factory, signed by your wallet."
              bodyClassName="space-y-4"
            >
              {RPC === null ? (
                <Notice tone="fault" title="Publishing is switched off">
                  {RPC_PROBLEM}
                </Notice>
              ) : state.status === "idle" ? (
                <Button
                  ref={createFocus.claim}
                  variant="primary"
                  onClick={() => create.start(createProcessorFlow(RPC))}
                >
                  Create GateQuest's processor
                </Button>
              ) : (
                <FlowSteps
                  publish={create}
                  network={PUBLISH_NETWORK}
                  what="createCPU"
                  announcer={CREATE_ANNOUNCER}
                  onCancel={createFocus.cancelled}
                  review={(cancel) => (
                    <CreateReview
                      publish={create}
                      network={PUBLISH_NETWORK}
                      cancel={cancel}
                    />
                  )}
                  result={(done) => (
                    <CreateResult state={done} publish={create} />
                  )}
                />
              )}
            </Panel>
          )}

          {created?.network === "x-layer" && createTx !== null ? (
            <PinSteps createTx={createTx} />
          ) : null}

          {transistors !== null ? (
            <MintSection
              mint={mint}
              onStart={() => {
                if (RPC !== null) {
                  mint.start(mintNandFlow(transistors, RPC), sessionWallet);
                }
              }}
            />
          ) : null}
        </div>

        <aside className="min-w-0 space-y-6">
          {GATEQUEST_PROCESSOR !== null ? (
            <PinnedFacts />
          ) : created !== null ? (
            <WhatsNext onXLayer={created.network === "x-layer"} />
          ) : (
            <WhatCreatingDoes />
          )}
        </aside>
      </div>
    </div>
  );
}
