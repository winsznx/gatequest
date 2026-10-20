import type { Bit } from "@gatequest/tapeout";
import { X_LAYER } from "@gatequest/tapeout";
import Link from "next/link";
import type { ReactElement, ReactNode } from "react";
import { formatBlock } from "@/components/machine/format";
import { cx } from "@/components/ui/class-names";
import { IconSpinner } from "@/components/ui/icons";
import { ValuePill } from "@/components/ui/value-pill";

export const TEXT_LINK =
  "rounded-chip underline decoration-graphite/50 underline-offset-2 hover:decoration-current";

/** A block number linked to the explorer. */
export function BlockLink({ block }: { block: bigint | number }): ReactElement {
  return (
    <a
      href={X_LAYER.explorer.blockUrl(block)}
      target="_blank"
      rel="noreferrer"
      className={cx(TEXT_LINK, "font-mono text-ink")}
    >
      {formatBlock(BigInt(block))}
      <span className="sr-only">
        {" "}
        (block on {X_LAYER.explorer.name}, opens in a new tab)
      </span>
    </a>
  );
}

/** An in-app link styled as text. */
export function TextLink({
  href,
  children,
  className,
}: {
  href: string;
  children: ReactNode;
  className?: string;
}): ReactElement {
  return (
    <Link href={href} className={cx(TEXT_LINK, className)}>
      {children}
    </Link>
  );
}

/** A value still on its way from X Layer. Never a number that looks final. */
export function Pending({ children }: { children: ReactNode }): ReactElement {
  return (
    <span className="inline-flex items-center gap-1.5 text-caution-ink">
      <IconSpinner size={14} />
      {children}
    </span>
  );
}

/** A value that could not be read, with the reason. */
export function Unread({ children }: { children: ReactNode }): ReactElement {
  return <span className="text-fault-ink">{children}</span>;
}

/** A box that scrolls on its own, reachable by keyboard so its overflow can be scrolled too. */
export function ScrollRegion({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string;
}): ReactElement {
  return (
    <section
      aria-label={label}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls must take focus so keyboard users can scroll it
      tabIndex={0}
      className={cx("overflow-auto", className)}
    >
      {children}
    </section>
  );
}

/** Output bits in pin order, each named for screen readers. */
export function OutputBits({
  bits,
  names,
}: {
  bits: readonly Bit[];
  names: readonly string[];
}): ReactElement {
  if (bits.length > 8) {
    return (
      <span className="font-mono text-ink" title={names.join(", ")}>
        {bits.join("")}
      </span>
    );
  }
  return (
    <span className="inline-flex gap-1">
      {bits.map((bit, position) => (
        <ValuePill
          // biome-ignore lint/suspicious/noArrayIndexKey: an output bit is identified by its pin position
          key={position}
          value={bit}
          label={names[position] ?? `Output ${position}`}
          size="sm"
        />
      ))}
    </span>
  );
}
