import type { ReactElement, ReactNode } from "react";

/**
 * Terms and values in two columns. Every list of facts in a wallet step shares one term column
 * width, so values start at the same place whichever list they are in, within a dialog or a page.
 */
export function Facts({ children }: { children: ReactNode }): ReactElement {
  return (
    <dl className="grid grid-cols-[7.5rem_minmax(0,1fr)] items-baseline gap-x-4 gap-y-2 text-meta sm:grid-cols-[9rem_minmax(0,1fr)]">
      {children}
    </dl>
  );
}

export function Fact({
  term,
  children,
}: {
  term: string;
  children: ReactNode;
}): ReactElement {
  return (
    <>
      <dt className="text-graphite">{term}</dt>
      <dd className="min-w-0 text-ink">{children}</dd>
    </>
  );
}

/** An amount of OKB in the UI's own type, its digits lined up: "about 0.0000178 OKB". */
export function Amount({ children }: { children: ReactNode }): ReactElement {
  return <span className="tabular-nums">{children}</span>;
}
