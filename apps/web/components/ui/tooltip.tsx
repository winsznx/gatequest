"use client";

import {
  type FocusEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cx } from "./class-names";
import { Shortcut } from "./kbd";

export type TooltipSide = "top" | "bottom";

export interface TooltipProps {
  content: ReactNode;
  /** The trigger: one focusable element, such as a Button. */
  children: ReactNode;
  /** Shown as key caps after the content: ["Mod", "Z"]. */
  shortcut?: readonly string[];
  side?: TooltipSide;
  /**
   * Links the content to the trigger with aria-describedby. Set false when the
   * content only repeats the trigger's accessible name (as IconButton does), so
   * screen readers do not hear it twice.
   */
  describe?: boolean;
  className?: string;
}

const OPEN_DELAY_MS = 350;
const CLOSE_DELAY_MS = 100;
const GAP_PX = 6;
const EDGE_PX = 8;

const FOCUSABLE =
  'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])';

/**
 * Places the bubble above the anchor (or below when there is no room), clamped
 * to the viewport. The bubble is a manual popover in the top layer, so no
 * overflow:hidden ancestor can clip it.
 */
function placeBubble(
  bubble: HTMLElement,
  anchor: HTMLElement,
  side: TooltipSide,
): void {
  const a = anchor.getBoundingClientRect();
  const b = bubble.getBoundingClientRect();
  const fitsAbove = a.top - GAP_PX - b.height >= EDGE_PX;
  const fitsBelow =
    a.bottom + GAP_PX + b.height <= window.innerHeight - EDGE_PX;
  const above =
    side === "top" ? fitsAbove || !fitsBelow : !fitsBelow && fitsAbove;
  const top = above ? a.top - GAP_PX - b.height : a.bottom + GAP_PX;
  const centered = a.left + a.width / 2 - b.width / 2;
  const left = Math.min(
    Math.max(centered, EDGE_PX),
    window.innerWidth - b.width - EDGE_PX,
  );
  bubble.style.top = `${Math.round(top)}px`;
  bubble.style.left = `${Math.round(left)}px`;
}

function findTrigger(
  anchor: HTMLElement,
  bubble: HTMLElement,
): HTMLElement | null {
  for (const element of anchor.querySelectorAll<HTMLElement>(FOCUSABLE)) {
    if (!bubble.contains(element)) return element;
  }
  return null;
}

function describedByIds(element: HTMLElement): string[] {
  return (element.getAttribute("aria-describedby") ?? "")
    .split(/\s+/)
    .filter(Boolean);
}

export function Tooltip({
  content,
  children,
  shortcut,
  side = "top",
  describe = true,
  className,
}: TooltipProps): ReactElement {
  const bubbleId = useId();
  const anchorRef = useRef<HTMLSpanElement>(null);
  const bubbleRef = useRef<HTMLSpanElement>(null);
  const openTimer = useRef<number | undefined>(undefined);
  const closeTimer = useRef<number | undefined>(undefined);
  const [open, setOpen] = useState(false);

  // The trigger may be rendered by a Server Component and arrive as a lazy
  // node, so it is linked through the DOM instead of by cloning the element.
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const bubble = bubbleRef.current;
    if (!describe || !anchor || !bubble) return;
    const trigger = findTrigger(anchor, bubble);
    if (!trigger) return;
    const ids = describedByIds(trigger);
    if (!ids.includes(bubbleId)) {
      trigger.setAttribute("aria-describedby", [...ids, bubbleId].join(" "));
    }
    return () => {
      const rest = describedByIds(trigger).filter((id) => id !== bubbleId);
      if (rest.length > 0) {
        trigger.setAttribute("aria-describedby", rest.join(" "));
      } else {
        trigger.removeAttribute("aria-describedby");
      }
    };
  }, [describe, bubbleId]);

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const bubble = bubbleRef.current;
    if (!open || !anchor || !bubble) return;

    if (!bubble.matches(":popover-open")) bubble.showPopover();
    placeBubble(bubble, anchor, side);

    // Focusing a trigger by Tab can scroll it into view, so a scroll follows the
    // anchor instead of closing; the tooltip closes once the anchor leaves view.
    let frame = 0;
    const follow = (): void => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const rect = anchor.getBoundingClientRect();
        const inView =
          rect.bottom > 0 &&
          rect.right > 0 &&
          rect.top < window.innerHeight &&
          rect.left < window.innerWidth;
        if (inView) placeBubble(bubble, anchor, side);
        else setOpen(false);
      });
    };
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", closeOnEscape);
    window.addEventListener("scroll", follow, { capture: true, passive: true });
    window.addEventListener("resize", follow);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener("keydown", closeOnEscape);
      window.removeEventListener("scroll", follow, { capture: true });
      window.removeEventListener("resize", follow);
      if (bubble.matches(":popover-open")) bubble.hidePopover();
    };
  }, [open, side]);

  useEffect(
    () => () => {
      window.clearTimeout(openTimer.current);
      window.clearTimeout(closeTimer.current);
    },
    [],
  );

  function clearTimers(): void {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
  }

  function openSoon(event: PointerEvent): void {
    if (event.pointerType === "touch") return;
    clearTimers();
    openTimer.current = window.setTimeout(() => setOpen(true), OPEN_DELAY_MS);
  }

  function closeSoon(event: PointerEvent): void {
    if (event.pointerType === "touch") return;
    clearTimers();
    closeTimer.current = window.setTimeout(
      () => setOpen(false),
      CLOSE_DELAY_MS,
    );
  }

  function openOnKeyboardFocus(event: FocusEvent): void {
    if (!event.target.matches(":focus-visible")) return;
    clearTimers();
    setOpen(true);
  }

  function closeNow(): void {
    clearTimers();
    setOpen(false);
  }

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: these listeners observe hover and focus on the trigger inside; the wrapper itself takes no input
    <span
      ref={anchorRef}
      className={cx("inline-flex", className)}
      onPointerEnter={openSoon}
      onPointerLeave={closeSoon}
      onPointerDown={closeNow}
      onFocus={openOnKeyboardFocus}
      onBlur={closeNow}
    >
      {children}
      <span
        ref={bubbleRef}
        id={bubbleId}
        role="tooltip"
        popover="manual"
        aria-hidden={describe ? undefined : true}
        onPointerEnter={clearTimers}
        onPointerLeave={closeSoon}
        className="fixed inset-auto m-0 max-w-64 rounded-control border-0 bg-ink px-2 py-1 text-meta text-bench shadow-lift transition-opacity duration-100 starting:opacity-0"
      >
        <span className="flex items-center gap-2">
          <span>{content}</span>
          {shortcut && shortcut.length > 0 ? (
            <Shortcut keys={shortcut} tone="inverse" />
          ) : null}
        </span>
      </span>
    </span>
  );
}
