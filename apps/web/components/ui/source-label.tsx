import type { ReactElement } from "react";
import { type SourceClass, sourceWords } from "@/lib/machine-state";
import { cx } from "./class-names";
import {
  IconBlock,
  IconBlockNested,
  IconBlockUser,
  IconBrowser,
  IconBrowserModules,
  type IconProps,
  IconSlashCircle,
  IconSpinner,
} from "./icons";

/** The five source classes from docs/ARCHITECTURE.md, plus the two read states. */
export type SourceLabelKind = SourceClass | "pending" | "unavailable";

export type SourceLabelSize = "sm" | "md";

type Origin = "local" | "chain" | "pending" | "unavailable";

interface SourceSpec {
  origin: Origin;
  Icon: (props: IconProps) => ReactElement;
  /** Why the label means what it says. Shown as the title. */
  detail: string;
}

const SOURCES: Record<SourceLabelKind, SourceSpec> = {
  LOCAL_DRAFT: {
    origin: "local",
    Icon: IconBrowser,
    detail: "Computed in this browser from your unpublished circuit.",
  },
  LOCAL_REF_PREVIEW: {
    origin: "local",
    Icon: IconBrowserModules,
    detail:
      "Computed in this browser from cached module truth tables. Not evaluated on X Layer.",
  },
  CHAIN_REFERENCE: {
    origin: "chain",
    Icon: IconBlock,
    detail: "Returned by eval on a published circuit on X Layer (chain 196).",
  },
  CHAIN_USER_PUBLISHED: {
    origin: "chain",
    Icon: IconBlockUser,
    detail:
      "Returned by eval on the circuit you taped out, read back from X Layer.",
  },
  CHAIN_PARENT_REF_VERIFIED: {
    origin: "chain",
    Icon: IconBlockNested,
    detail:
      "Returned by eval on a deployed parent circuit whose netlist was read back and holds a REF to another author's circuit.",
  },
  pending: {
    origin: "pending",
    Icon: IconSpinner,
    detail:
      "The X Layer read is in flight. Nothing is labelled as on chain until it returns.",
  },
  unavailable: {
    origin: "unavailable",
    Icon: IconSlashCircle,
    detail:
      "The X Layer read failed or timed out. No local value is shown in its place.",
  },
};

/**
 * Local and chain must never look alike: local labels are hollow with a dashed
 * edge, chain labels are filled with a solid edge, and each class has its own
 * icon and words.
 */
const ORIGIN_STYLES: Record<Origin, { box: string; icon: string }> = {
  local: {
    box: "border-dashed border-graphite/55 text-graphite",
    icon: "text-graphite",
  },
  chain: {
    box: "border-solid border-signal-hi-ink/45 bg-signal-hi/8 text-ink",
    icon: "text-signal-hi-ink",
  },
  pending: {
    box: "border-dashed border-caution-ink/55 bg-caution/8 text-caution-ink",
    icon: "text-caution-ink",
  },
  unavailable: {
    box: "border-solid border-fault-ink/45 bg-fault/8 text-fault-ink",
    icon: "text-fault-ink",
  },
};

const SIZES: Record<SourceLabelSize, string> = {
  sm: "min-h-6 gap-1 px-1.5 text-meta-sm [&_svg]:size-3.5",
  md: "min-h-7 gap-1.5 px-2 text-meta [&_svg]:size-4",
};

function sentenceCase(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function sourceLabelText(kind: SourceLabelKind): string {
  if (kind === "pending") return "Waiting for X Layer";
  if (kind === "unavailable") return "X Layer result unavailable";
  return sentenceCase(sourceWords(kind));
}

export function sourceDetail(kind: SourceLabelKind): string {
  return SOURCES[kind].detail;
}

export interface SourceLabelProps {
  source: SourceLabelKind;
  size?: SourceLabelSize;
  className?: string;
}

export function SourceLabel({
  source,
  size = "md",
  className,
}: SourceLabelProps): ReactElement {
  const { origin, Icon, detail } = SOURCES[source];
  const styles = ORIGIN_STYLES[origin];
  return (
    <span
      title={detail}
      data-source={source}
      data-origin={origin}
      className={cx(
        "inline-flex max-w-full items-center rounded-chip border py-0.5 font-medium leading-tight",
        SIZES[size],
        styles.box,
        className,
      )}
    >
      <Icon className={cx("shrink-0", styles.icon)} />
      <span>{sourceLabelText(source)}</span>
    </span>
  );
}
