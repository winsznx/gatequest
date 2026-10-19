import type { ReactElement } from "react";

/** Marks a demo as made up: nothing inside it was read from X Layer. */
export function ExampleBadge(): ReactElement {
  return (
    <span className="shrink-0 rounded-chip border border-dashed border-graphite/55 px-1.5 text-meta-sm text-graphite">
      Example state
    </span>
  );
}
