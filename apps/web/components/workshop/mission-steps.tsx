import { MISSIONS, type MissionId } from "@gatequest/content";
import Link from "next/link";
import type { ReactElement } from "react";
import { cx } from "@/components/ui/class-names";

/** The campaign in order. The numbers are the missions' order, so they carry meaning. */
export function MissionSteps({
  current,
}: {
  current: MissionId | null;
}): ReactElement {
  return (
    <nav aria-label="Missions">
      <ol className="flex flex-wrap gap-1.5">
        {MISSIONS.map((mission) => {
          const active = mission.id === current;
          return (
            <li key={mission.id}>
              <Link
                href={`/play/${mission.id}`}
                // Per-link prefetching resolves the mission's own part of the page, not just the shared shell.
                prefetch
                aria-current={active ? "page" : undefined}
                className={cx(
                  "inline-flex h-9 min-w-9 items-center justify-center gap-2 rounded-control border px-1.5 text-control transition-colors duration-150 max-sm:h-11 max-sm:min-w-11",
                  active
                    ? "border-signal-hi-ink bg-tray pr-3 text-ink"
                    : "border-rule bg-paper text-graphite hover:border-graphite hover:text-ink sm:pr-3",
                )}
              >
                <span
                  aria-hidden="true"
                  className={cx(
                    "flex size-6 items-center justify-center rounded-chip border text-meta-sm font-semibold",
                    active
                      ? "border-signal-hi-ink bg-signal-hi-ink text-on-signal"
                      : "border-rule text-graphite",
                  )}
                >
                  {mission.order}
                </span>
                {/* On a phone only the current mission spells its title out. */}
                <span className={cx(!active && "sr-only sm:not-sr-only")}>
                  <span className="sr-only">Mission {mission.order}: </span>
                  {mission.title}
                </span>
              </Link>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
