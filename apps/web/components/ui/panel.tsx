import type { ComponentPropsWithoutRef, ReactElement, ReactNode } from "react";
import { cx } from "./class-names";

export interface PanelProps
  extends Omit<ComponentPropsWithoutRef<"section">, "title"> {
  title?: ReactNode;
  titleAs?: "h2" | "h3" | "h4";
  description?: ReactNode;
  /** Controls aligned with the title, such as a CopyButton or Tabs toggle. */
  actions?: ReactNode;
  /** "tray" for raised surfaces like the palette. */
  tone?: "paper" | "tray";
  bodyClassName?: string;
}

/**
 * A plain bordered surface. No shadow: panels rest, only lifted things cast one. A panel
 * with a text title is a region named by it, so assistive tech can jump between panels.
 */
export function Panel({
  title,
  titleAs: Heading = "h2",
  description,
  actions,
  tone = "paper",
  className,
  bodyClassName,
  children,
  ...rest
}: PanelProps): ReactElement {
  const hasHeader = title !== undefined || actions !== undefined;
  return (
    <section
      aria-label={typeof title === "string" ? title : undefined}
      className={cx(
        "min-w-0 rounded-panel border border-rule text-ink",
        tone === "paper" ? "bg-paper" : "bg-tray",
        className,
      )}
      {...rest}
    >
      {hasHeader ? (
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-4 pt-4 md:px-5 md:pt-5">
          <div className="min-w-0">
            {title !== undefined ? (
              <Heading className="text-h3">{title}</Heading>
            ) : null}
            {description !== undefined ? (
              <div className="mt-1 text-meta text-graphite">{description}</div>
            ) : null}
          </div>
          {actions !== undefined ? (
            <div className="flex shrink-0 items-center gap-2">{actions}</div>
          ) : null}
        </div>
      ) : null}
      <div className={cx("p-4 md:p-5", bodyClassName)}>{children}</div>
    </section>
  );
}
