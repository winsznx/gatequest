import { type ReactElement, useEffect, useEffectEvent, useState } from "react";
import { cx } from "@/components/ui/class-names";
import { Notice, type NoticeTone } from "@/components/ui/notice";

export interface EditorNotice {
  /** Increments per notice, so repeating the same reason still restarts the timer. */
  id: number;
  message: string;
  tone: Extract<NoticeTone, "caution" | "info">;
}

const VISIBLE_MS = 6000;

function NoticeCard({
  notice,
  onDismiss,
}: {
  notice: EditorNotice;
  onDismiss: () => void;
}): ReactElement {
  const [paused, setPaused] = useState(false);
  const dismiss = useEffectEvent(onDismiss);

  useEffect(() => {
    if (paused) return;
    const timer = window.setTimeout(() => dismiss(), VISIBLE_MS);
    return () => window.clearTimeout(timer);
  }, [paused]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hover and focus inside the notice only pause its timer; the dismiss button is the control.
    <div
      className="gq-notice pointer-events-auto w-full max-w-md min-w-0 rounded-control bg-paper shadow-lift"
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <Notice
        tone={notice.tone}
        title={notice.message}
        onDismiss={onDismiss}
        className="py-2.5"
      />
    </div>
  );
}

/**
 * Non-blocking feedback over the board, such as why a connection was refused.
 * The live region stays mounted so each new message is announced, and the
 * message waits while it is hovered or focused.
 */
export function ConnectNotice({
  notice,
  onDismiss,
  className,
}: {
  notice: EditorNotice | null;
  onDismiss: () => void;
  className?: string;
}): ReactElement {
  return (
    // biome-ignore lint/a11y/useSemanticElements: <output> only holds phrasing content and the notice is a block.
    <div
      role="status"
      aria-live="polite"
      className={cx("pointer-events-none", className)}
    >
      {notice && (
        <NoticeCard key={notice.id} notice={notice} onDismiss={onDismiss} />
      )}
    </div>
  );
}
