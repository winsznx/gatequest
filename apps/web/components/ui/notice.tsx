import type { ReactElement, ReactNode } from "react";
import { cx } from "./class-names";
import { IconButton } from "./icon-button";
import {
  IconCaution,
  IconClose,
  IconFault,
  IconInfo,
  IconPass,
  type IconProps,
} from "./icons";

export type NoticeTone = "info" | "caution" | "fault" | "pass";

interface ToneSpec {
  Icon: (props: IconProps) => ReactElement;
  box: string;
  icon: string;
}

/** Each tone has its own icon shape (circle, triangle, octagon, tick), not just a color. */
const TONES: Record<NoticeTone, ToneSpec> = {
  info: {
    Icon: IconInfo,
    box: "border-signal-hi-ink/30 bg-signal-hi/8",
    icon: "text-signal-hi-ink",
  },
  caution: {
    Icon: IconCaution,
    box: "border-caution-ink/35 bg-caution/10",
    icon: "text-caution-ink",
  },
  fault: {
    Icon: IconFault,
    box: "border-fault-ink/35 bg-fault/8",
    icon: "text-fault-ink",
  },
  pass: {
    Icon: IconPass,
    box: "border-pass-ink/35 bg-pass/8",
    icon: "text-pass-ink",
  },
};

export interface NoticeProps {
  tone: NoticeTone;
  /** What happened, as a sentence: "This pin already has an input." */
  title: ReactNode;
  /** What to do next. */
  children?: ReactNode;
  /** Buttons that resolve it, such as "Retry". */
  action?: ReactNode;
  /**
   * Announce it when it appears. Faults interrupt (role="alert"), other tones
   * wait their turn (role="status"). Leave off for notices present on load.
   */
  live?: boolean;
  onDismiss?: () => void;
  className?: string;
}

export function Notice({
  tone,
  title,
  children,
  action,
  live = false,
  onDismiss,
  className,
}: NoticeProps): ReactElement {
  const { Icon, box, icon } = TONES[tone];
  const role = live ? (tone === "fault" ? "alert" : "status") : undefined;
  return (
    <div
      role={role}
      data-tone={tone}
      className={cx("flex gap-3 rounded-control border p-3", box, className)}
    >
      <Icon size={18} className={cx("mt-[3px] shrink-0", icon)} />
      <div className="min-w-0 flex-1">
        <div className="font-medium text-ink">{title}</div>
        {children !== undefined ? (
          <div className="mt-0.5 text-graphite">{children}</div>
        ) : null}
        {action !== undefined ? (
          <div className="mt-3 flex flex-wrap gap-2">{action}</div>
        ) : null}
      </div>
      {onDismiss ? (
        <IconButton
          label="Dismiss"
          size="sm"
          tooltip={false}
          onClick={onDismiss}
          className="-mt-1 -mr-1"
        >
          <IconClose />
        </IconButton>
      ) : null}
    </div>
  );
}
