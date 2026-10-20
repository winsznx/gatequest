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
   * wait their turn (role="status"). Only the title and text are announced, not
   * the buttons. Leave off for notices present on load.
   */
  live?: boolean;
  onDismiss?: () => void;
  className?: string;
}

/**
 * In a wide column the icon hangs in its own gutter. In a narrow one, such as the
 * workshop inspector, it sits inline with the title and the text drops to meta size,
 * so the body keeps a readable line instead of two or three words.
 */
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
      data-tone={tone}
      className={cx("@container rounded-control border p-3", box, className)}
    >
      <div className="flex gap-3">
        <Icon
          size={18}
          className={cx("mt-[3px] hidden shrink-0 @min-[22rem]:block", icon)}
        />
        <div className="min-w-0 flex-1 text-meta @min-[22rem]:text-body">
          <div role={role} className="max-w-measure">
            <div className="font-medium text-ink">
              <Icon
                size={16}
                className={cx(
                  "mr-1.5 inline-block align-[-3px] @min-[22rem]:hidden",
                  icon,
                )}
              />
              {title}
            </div>
            {children !== undefined ? (
              <div className="mt-0.5 text-graphite">{children}</div>
            ) : null}
          </div>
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
    </div>
  );
}
