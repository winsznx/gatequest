import type { ReactElement } from "react";

/** First tab stop on every page. Targets <main id="main"> in the root layout. */
export function SkipLink(): ReactElement {
  return (
    <a
      href="#main"
      className="sr-only rounded-control bg-ink px-3 py-2 text-control text-bench focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50"
    >
      Skip to content
    </a>
  );
}
