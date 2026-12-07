import { MISSIONS, type MissionId } from "@gatequest/content";
import type { ReactElement } from "react";
import { ButtonLink } from "@/components/ui/button-link";
import { assignmentPath } from "@/lib/classroom";
import { HEADLINE, LEAD, Screen } from "./screen";

const EXAMPLE_MISSIONS: readonly MissionId[] = ["loading-gate", "half-adder"];
/** A preview only: nobody made this class. Codes use the studio's own alphabet. */
const EXAMPLE_PATH = assignmentPath({
  code: "GATES2",
  name: "Your class",
  missions: [...EXAMPLE_MISSIONS],
  due: null,
});

const TIERS: readonly { who: string; what: string }[] = [
  { who: "Learners", what: "Free" },
  { who: "Teachers and clubs", what: "Paid plan, planned and not yet charged" },
];

/** Screen 6. Words and tiers on the left, the studio's assignment panel on the right. */
export function TeachersScreen(): ReactElement {
  return (
    <Screen labelledBy="teachers-heading">
      <div className="grid items-center gap-x-[clamp(2rem,5vw,5rem)] gap-y-[clamp(1rem,3svh,2rem)] lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <div>
          <h2 id="teachers-heading" className={HEADLINE}>
            One link gives a whole class the lab.
          </h2>
          <p className={`${LEAD} mt-[clamp(0.5rem,2svh,1.25rem)] max-w-[30em]`}>
            Students need no accounts or wallets. You see which cases the class
            keeps failing.
          </p>
          <dl className="mt-[clamp(1rem,3svh,2rem)] grid max-w-md grid-cols-[auto_1fr] gap-x-6 border-t border-rule">
            {TIERS.map((tier) => (
              <div
                key={tier.who}
                className="col-span-2 grid grid-cols-subgrid border-b border-rule py-[clamp(0.4rem,1.4svh,0.75rem)]"
              >
                <dt className="text-control text-ink">{tier.who}</dt>
                <dd className="text-control text-graphite">{tier.what}</dd>
              </div>
            ))}
          </dl>
          <ButtonLink
            href="/teach"
            variant="primary"
            size="lg"
            className="mt-[clamp(1rem,3svh,2rem)]"
          >
            Set up a class
          </ButtonLink>
        </div>

        <figure
          aria-label="Preview of the teacher studio's assignment panel"
          className="rounded-panel border border-rule bg-paper p-[clamp(0.875rem,2.4svh,1.5rem)]"
        >
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-h3 text-ink">Assignment link</p>
            <span className="rounded-chip border border-rule px-1.5 text-meta-sm text-graphite">
              Preview
            </span>
          </div>
          <p className="mt-1 text-meta text-graphite">
            Send this to the class. It carries the class code, name, missions
            and due date, and nothing about any student.
          </p>
          <p className="mt-3 rounded-control border border-rule bg-bench px-3 py-2 font-mono text-meta break-all text-ink">
            {EXAMPLE_PATH}
          </p>
          <p className="mt-4 text-control text-ink max-sm:hidden">Missions</p>
          <ul className="mt-1.5 grid gap-1 max-sm:hidden">
            {MISSIONS.map((mission) => {
              const on = EXAMPLE_MISSIONS.includes(mission.id);
              return (
                <li
                  key={mission.id}
                  className="flex items-center gap-2 text-meta"
                >
                  <span
                    aria-hidden="true"
                    className={
                      on
                        ? "flex size-4 items-center justify-center rounded-chip bg-signal-hi-ink text-[10px] text-on-signal"
                        : "size-4 rounded-chip border border-rule"
                    }
                  >
                    {on ? "✓" : ""}
                  </span>
                  <span className={on ? "text-ink" : "text-graphite"}>
                    {mission.order}. {mission.title}
                    <span className="sr-only">
                      {on ? ", assigned" : ", not assigned"}
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
          <p className="mt-4 border-t border-rule pt-3 text-meta text-graphite max-sm:hidden">
            Students send back a short progress code. The studio shows who
            passed every case and the cases the class got wrong first.
          </p>
        </figure>
      </div>
    </Screen>
  );
}
