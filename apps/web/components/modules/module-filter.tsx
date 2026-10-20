"use client";

import type { CuratedModule } from "@gatequest/content";
import { type ReactElement, type ReactNode, useId, useState } from "react";
import { cx } from "@/components/ui/class-names";
import {
  MODULE_FILTERS,
  MODULE_GROUPS,
  type ModuleFilterId,
  matchesFilter,
} from "./module-catalog";

/** A module entry rendered on the server, with what the filter needs to know about it. */
export interface FilterableEntry
  extends Pick<CuratedModule, "key" | "function" | "category"> {
  content: ReactNode;
}

/** The filter over the library: radio buttons for what a module computes, then the groups. */
export function ModuleFilter({
  entries,
}: {
  entries: readonly FilterableEntry[];
}): ReactElement {
  const [filter, setFilter] = useState<ModuleFilterId>("all");
  const baseId = useId();
  const visible = entries.filter((entry) => matchesFilter(entry, filter));

  return (
    <div className="mt-10">
      <fieldset>
        <legend className="text-control text-ink">Show modules</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {MODULE_FILTERS.map((option) => {
            const selected = option.id === filter;
            const count = entries.filter((entry) =>
              matchesFilter(entry, option.id),
            ).length;
            return (
              <label
                key={option.id}
                className={cx(
                  "inline-flex h-9 cursor-pointer select-none items-center gap-2 rounded-control border px-3 text-control transition-colors duration-150 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-signal-hi-ink max-sm:h-11",
                  selected
                    ? "border-signal-hi-ink bg-signal-hi/10 text-ink"
                    : "border-rule bg-paper text-graphite hover:border-graphite/60 hover:text-ink",
                )}
              >
                <input
                  type="radio"
                  name={`${baseId}-function`}
                  value={option.id}
                  checked={selected}
                  onChange={() => setFilter(option.id)}
                  className="sr-only"
                />
                {option.label}
                <span className="font-mono text-meta-sm text-graphite">
                  {count}
                  <span className="sr-only">
                    {count === 1 ? " module" : " modules"}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>
      <p aria-live="polite" className="mt-3 text-meta text-graphite">
        Showing {visible.length} of {entries.length} curated modules.
      </p>

      {MODULE_GROUPS.map((group) => {
        const shown = visible.filter(
          (entry) => entry.category === group.category,
        );
        if (shown.length === 0) return null;
        const headingId = `${baseId}-${group.category}`;
        return (
          <section
            key={group.category}
            aria-labelledby={headingId}
            className="mt-10"
          >
            <h2 id={headingId} className="text-h2">
              {group.title}
            </h2>
            <p className="mt-2 max-w-measure text-graphite">
              {group.description}
            </p>
            <ul className="mt-5 divide-y divide-rule rounded-panel border border-rule bg-paper">
              {shown.map((entry) => (
                <li key={entry.key}>{entry.content}</li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
