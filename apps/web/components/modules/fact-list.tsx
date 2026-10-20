import type { ReactElement, ReactNode } from "react";
import { cx } from "@/components/ui/class-names";

/**
 * A label column and a value column. Values wrap rather than widen the page. Every row is
 * at least as tall as a copy button, so rows with and without one sit at the same pitch.
 */
export function FactList({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}): ReactElement {
  return (
    <dl
      className={cx(
        "grid auto-rows-[minmax(2rem,auto)] grid-cols-[minmax(6rem,max-content)_minmax(0,1fr)] items-center gap-x-4 gap-y-1 text-meta",
        className,
      )}
    >
      {children}
    </dl>
  );
}

export function Fact({
  label,
  children,
}: {
  label: ReactNode;
  children: ReactNode;
}): ReactElement {
  return (
    <>
      <dt className="text-graphite">{label}</dt>
      <dd className="flex min-w-0 max-w-measure flex-wrap items-center gap-x-2 gap-y-1 text-ink">
        {children}
      </dd>
    </>
  );
}
