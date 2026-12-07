import type { ReactElement, ReactNode } from "react";
import { cx } from "@/components/ui/class-names";

type ScreenFit = "first" | "middle" | "last";

/** How much of the viewport a screen fills: the first shares it with the header, the last with the footer. */
const FIT: Record<ScreenFit, string> = {
  first: "min-h-[calc(100svh-var(--site-header-h))]",
  middle: "min-h-svh",
  last: "min-h-[calc(100svh-var(--site-footer-h))]",
};

interface ScreenProps {
  /** The id of the screen's heading, which names the section. */
  labelledBy: string;
  fit?: ScreenFit;
  /** Puts the screen in the dark theme, whatever the page's theme. */
  dark?: boolean;
  className?: string;
  children: ReactNode;
}

/**
 * One full screen of the landing page. Content is composed to fit inside the viewport at
 * 1440x900, 1366x768, 390x844 and 360x740, so a screen at rest shows nothing of its neighbours.
 */
export function Screen({
  labelledBy,
  fit = "middle",
  dark = false,
  className,
  children,
}: ScreenProps): ReactElement {
  return (
    <section
      aria-labelledby={labelledBy}
      data-screen
      {...(dark ? { "data-theme": "dark" } : {})}
      className={cx(
        "flex flex-col bg-bench text-ink",
        FIT[fit],
        dark ? "" : "border-t border-rule first:border-t-0",
        className,
      )}
    >
      <div className="page-width flex flex-1 flex-col justify-center py-[clamp(1.25rem,4svh,3.5rem)]">
        {children}
      </div>
    </section>
  );
}

/** A screen's small label: what the screen is about, in a few plain words. */
export function ScreenLabel({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}): ReactElement {
  return (
    <p className={cx("text-control text-signal-hi-ink", className)}>
      {children}
    </p>
  );
}

/** Headline sizes: they shrink with the viewport's width and, on short screens, its height. */
export const HEADLINE =
  "text-balance font-semibold tracking-[-0.025em] text-[min(clamp(2rem,1.1rem+3.4vw,4rem),8svh)] leading-[1.04]";
export const HEADLINE_XL =
  "text-balance font-semibold tracking-[-0.03em] text-[min(clamp(2.25rem,0.9rem+5vw,5.5rem),10svh)] leading-[1.02]";
export const LEAD =
  "text-pretty text-graphite text-[clamp(1rem,0.92rem+0.35vw,1.25rem)] leading-[1.5]";
