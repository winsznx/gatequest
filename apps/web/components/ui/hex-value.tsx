import type { ReactElement } from "react";
import { cx } from "./class-names";
import { CopyButton } from "./copy-button";
import { truncateMiddle } from "./format-hex";

export { truncateMiddle } from "./format-hex";

export type HexValueSize = "sm" | "md";

const TEXT_SIZES: Record<HexValueSize, string> = {
  sm: "text-meta-sm",
  md: "text-meta",
};

export interface HexValueProps {
  /** An address, digest, packed byte string or calldata. */
  value: string;
  /** What the value is, in lower case: "processor address", "calldata". Names the copy button. */
  label: string;
  head?: number;
  tail?: number;
  copy?: boolean;
  /** Links the value, such as to the X Layer explorer. Opens in a new tab. */
  href?: string;
  size?: HexValueSize;
  className?: string;
}

export function HexValue({
  value,
  label,
  head = 4,
  tail = 4,
  copy = true,
  href,
  size = "md",
  className,
}: HexValueProps): ReactElement {
  const shown = truncateMiddle(value, head, tail);
  const text = cx("font-mono text-ink", TEXT_SIZES[size]);
  return (
    <span
      data-hex={value}
      className={cx(
        "inline-flex max-w-full items-center gap-1 align-middle",
        className,
      )}
    >
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          title={value}
          className={cx(
            text,
            "rounded-chip underline decoration-graphite/50 underline-offset-2 hover:decoration-current",
          )}
        >
          {shown}
          <span className="sr-only"> ({label}, opens in a new tab)</span>
        </a>
      ) : (
        <span title={value} className={text}>
          {shown}
        </span>
      )}
      {/* The negative margin keeps the button from growing the line it sits in, so rows of
          values line up whether or not they can be copied. */}
      {copy ? (
        <CopyButton value={value} label={label} className="-my-1.5" />
      ) : null}
    </span>
  );
}
