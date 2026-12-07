"use client";

import {
  type CuratedModule,
  SEED_HOST,
  type SeededComposition,
} from "@gatequest/content";
import { X_LAYER } from "@gatequest/tapeout";
import Link from "next/link";
import type { ReactElement } from "react";
import { circuitPath } from "@/components/modules/circuit-target";
import { curatedAt } from "@/components/publish/quote-summary";
import { Button } from "@/components/ui/button";
import { ButtonLink } from "@/components/ui/button-link";
import { truncateMiddle } from "@/components/ui/format-hex";
import { HexValue } from "@/components/ui/hex-value";
import { Notice } from "@/components/ui/notice";
import { Panel } from "@/components/ui/panel";
import { joinWords } from "@/lib/hints";
import type { ChainSource } from "@/lib/machine-state";
import { curatedModuleLabel } from "@/lib/module-machine";
import type { SeededParentCheck } from "./use-seeded-parent";

interface SeededRunPanelProps {
  seed: SeededComposition;
  /** Where the read and checks of the parent stand. */
  check: SeededParentCheck;
  /** The label the machine runs this parent under, or null while it runs the draft. */
  runningAs: ChainSource | null;
  /** Reads the parent back from X Layer and runs the machine on it once every check passed. */
  onRun: () => void;
}

/** A REF child and who taped it out, as the running panel credits it. */
function ChildCredit({
  module,
  explorer,
}: {
  module: CuratedModule;
  explorer: boolean;
}): ReactElement {
  const author = module.author?.address ?? null;
  return (
    <li className="text-meta text-ink">
      {curatedModuleLabel(module)},{" "}
      {author === null ? (
        <span className="text-graphite">its author is not pinned</span>
      ) : (
        <>
          <span className="text-graphite">by </span>
          <HexValue
            value={author}
            label="author address"
            size="sm"
            {...(explorer ? { href: X_LAYER.explorer.addressUrl(author) } : {})}
          />
        </>
      )}
    </li>
  );
}

/**
 * The parent the GateQuest team prepublished for this mission, which a guest can run without a
 * wallet. Pressing run reads it back from X Layer and checks it before it moves anything; a
 * parent that fails a check never drives the machine, and the notice says which check failed.
 * While it runs, the bar beside the machine says so; this panel shows whose modules it reuses,
 * which is what its label rests on.
 */
export function SeededRunPanel({
  seed,
  check,
  runningAs,
  onRun,
}: SeededRunPanelProps): ReactElement {
  const children = seed.refs.map((ref) => {
    const module = curatedAt(ref.cpu, BigInt(ref.circuitId));
    return module
      ? curatedModuleLabel(module)
      : `#${ref.circuitId} on ${truncateMiddle(ref.cpu)}`;
  });
  const credited = check.status === "passed" ? check.verdict.children : [];
  const [onlyProblem] = check.status === "refused" ? check.problems : [];

  return (
    <Panel
      title="Prepublished demo composition"
      description="A parent circuit the GateQuest team taped out on X Layer for this mission."
      bodyClassName="space-y-4"
    >
      <p className="text-meta text-ink">
        Circuit{" "}
        <Link
          href={circuitPath(seed.cpu, seed.circuitId)}
          className="rounded-chip font-mono text-signal-hi-ink underline decoration-signal-hi-ink/40 underline-offset-2 hover:decoration-current"
        >
          #{seed.circuitId}
        </Link>{" "}
        on {SEED_HOST.name}'s processor reuses {joinWords(children)} through
        REF.
      </p>
      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1.5 text-meta">
        <dt className="text-graphite">Published by</dt>
        <dd className="min-w-0">
          <HexValue
            value={seed.author}
            label="address that published it"
            href={X_LAYER.explorer.addressUrl(seed.author)}
            size="sm"
          />
        </dd>
        <dt className="text-graphite">Transaction</dt>
        <dd className="min-w-0">
          <HexValue
            value={seed.tapeoutTx}
            label="tape-out transaction"
            href={X_LAYER.explorer.txUrl(seed.tapeoutTx)}
            head={8}
            tail={6}
            size="sm"
          />
        </dd>
      </dl>

      {runningAs !== null ? (
        <div className="space-y-3">
          <p className="text-meta text-ink">
            {runningAs === "CHAIN_PARENT_REF_VERIFIED"
              ? "X Layer's copy reuses modules that other authors taped out:"
              : "X Layer's copy reuses these modules, but GateQuest couldn't show that every one of them comes from another author:"}
          </p>
          <ul className="list-disc space-y-1 pl-5 marker:text-graphite">
            {credited.map((module) => (
              <ChildCredit key={module.key} module={module} explorer />
            ))}
          </ul>
          <ButtonLink href={circuitPath(seed.cpu, seed.circuitId)}>
            Open circuit #{seed.circuitId}
          </ButtonLink>
        </div>
      ) : (
        <Button
          variant="primary"
          className="h-auto min-h-10 whitespace-normal py-2 text-left max-sm:w-full max-sm:justify-start"
          loading={check.status === "checking"}
          loadingLabel="Reading from X Layer"
          onClick={onRun}
        >
          Run on X Layer
        </Button>
      )}

      {check.status === "refused" ? (
        <Notice
          tone="fault"
          live
          title="This parent doesn't match what GateQuest checked"
        >
          {check.problems.length === 1 && onlyProblem !== undefined ? (
            onlyProblem
          ) : (
            <ul className="mt-1 list-disc space-y-1 pl-5">
              {check.problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          )}{" "}
          The machine stays on your draft.
        </Notice>
      ) : null}
      {check.status === "unread" ? (
        <Notice
          tone="caution"
          live
          title="The parent could not be read"
          action={
            check.retryable ? (
              <Button onClick={onRun}>Try again</Button>
            ) : undefined
          }
        >
          {check.message} The machine stays on your draft.
        </Notice>
      ) : null}
    </Panel>
  );
}
