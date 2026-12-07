"use client";

import type { MissionId } from "@gatequest/content";
import Link from "next/link";
import { type ReactElement, useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { cx } from "@/components/ui/class-names";
import { CopyButton } from "@/components/ui/copy-button";
import { IconPass } from "@/components/ui/icons";
import {
  cleanText,
  encodeProgress,
  MAX_PSEUDONYM,
  parseAssignmentQuery,
} from "@/lib/classroom";
import {
  joinAssignment,
  leaveAssignment,
  setPseudonym,
  useActiveAssignment,
  useStudentProgress,
} from "@/lib/classroom-store";
import { formatDue, missionById, TEXT_FIELD_CLASS } from "./mission-rows";

/**
 * Joins the class in this page's assignment link, if it has one. The link is the external
 * system: once its class is stored, the workshop shows it on every mission without the query.
 */
function useJoinFromLink(): void {
  useEffect(() => {
    const assignment = parseAssignmentQuery(window.location.search);
    if (assignment !== null) joinAssignment(assignment);
  }, []);
}

/**
 * The student's side of a class: what was assigned, their runs on it, and a progress code they
 * can hand to their teacher. Nothing here leaves the browser unless the student copies the code.
 */
const CLASS_PANEL_ID = "class-panel";

/** A slim line under the mission title, so a student who opened a class link sees it and can jump to the progress code. */
export function AssignmentBanner(): ReactElement | null {
  const assignment = useActiveAssignment();
  if (assignment === null) return null;
  return (
    <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-graphite">
      <span>
        Class assignment: <span className="text-ink">{assignment.name}</span>
        {assignment.due === null ? null : `, due ${formatDue(assignment.due)}`}
      </span>
      <a
        href={`#${CLASS_PANEL_ID}`}
        className="font-medium text-signal-hi-ink underline-offset-2 hover:underline"
      >
        Get your progress code
      </a>
    </p>
  );
}

export function AssignmentPanel({
  missionId,
}: {
  missionId: MissionId;
}): ReactElement | null {
  useJoinFromLink();
  const assignment = useActiveAssignment();
  const progress = useStudentProgress(assignment?.code ?? null);
  const [issued, setIssued] = useState<{ code: string; at: string } | null>(
    null,
  );
  const nameId = useId();
  if (assignment === null) return null;

  const pseudonym = cleanText(progress.pseudonym, MAX_PSEUDONYM);
  const assigned = assignment.missions.includes(missionId);
  const code =
    issued === null || pseudonym === ""
      ? null
      : encodeProgress({
          classCode: assignment.code,
          pseudonym,
          issuedAt: issued.at,
          missions: progress.missions,
        });
  const stale = code !== null && issued !== null && code !== issued.code;

  function makeCode(): void {
    if (assignment === null || pseudonym === "") return;
    const at = new Date().toISOString();
    setIssued({
      at,
      code: encodeProgress({
        classCode: assignment.code,
        pseudonym,
        issuedAt: at,
        missions: progress.missions,
      }),
    });
  }

  return (
    <section
      id={CLASS_PANEL_ID}
      aria-labelledby={`${nameId}-title`}
      className="max-w-measure scroll-mt-24 space-y-4 rounded-panel border border-rule bg-paper p-4 md:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h2 id={`${nameId}-title`} className="text-h3">
            {assignment.name}
          </h2>
          <p className="mt-0.5 text-meta text-graphite">
            Class <span className="font-mono text-ink">{assignment.code}</span>
            {assignment.due === null
              ? null
              : `, due ${formatDue(assignment.due)}`}
          </p>
        </div>
        <Button variant="quiet" size="sm" onClick={leaveAssignment}>
          Leave class
        </Button>
      </div>

      <ol className="flex flex-wrap gap-1.5" aria-label="Assigned missions">
        {assignment.missions.map((id) => {
          const mission = missionById(id);
          const done = progress.missions[id]?.completed === true;
          return (
            <li key={id}>
              <Link
                href={`/play/${id}`}
                aria-current={id === missionId ? "page" : undefined}
                className={cx(
                  "inline-flex h-8 items-center gap-1.5 rounded-control border px-2.5 text-meta transition-colors duration-150 max-sm:h-11",
                  id === missionId
                    ? "border-signal-hi-ink bg-tray text-ink"
                    : "border-rule bg-paper text-graphite hover:border-graphite hover:text-ink",
                )}
              >
                {done ? <IconPass className="size-3.5 text-pass-ink" /> : null}
                {mission?.title ?? id}
                <span className="sr-only">{done ? ", passed" : ""}</span>
              </Link>
            </li>
          );
        })}
      </ol>

      {assigned ? (
        <p className="text-meta text-graphite">
          Each press of Run all cases on an assigned mission is counted here, in
          this browser.
        </p>
      ) : (
        <p className="text-meta text-caution-ink">
          Your class did not assign this mission, so runs here are not counted.
        </p>
      )}

      <div className="space-y-3 border-t border-rule pt-4">
        <h3 className="text-control font-semibold">
          Progress code for your teacher
        </h3>
        <div>
          <label htmlFor={`${nameId}-name`} className="text-control text-ink">
            Name your teacher knows you by
          </label>
          <input
            id={`${nameId}-name`}
            value={progress.pseudonym}
            maxLength={MAX_PSEUDONYM}
            onChange={(event) =>
              setPseudonym(assignment.code, event.target.value)
            }
            placeholder="A nickname is fine"
            autoComplete="off"
            aria-describedby={`${nameId}-name-hint`}
            className={TEXT_FIELD_CLASS}
          />
          <p
            id={`${nameId}-name-hint`}
            className="mt-1.5 text-meta text-graphite"
          >
            It stays in this browser and goes only into the code you copy.
          </p>
        </div>
        <Button
          variant={code === null ? "primary" : "secondary"}
          size="sm"
          onClick={makeCode}
          disabled={pseudonym === ""}
        >
          {code === null ? "Make progress code" : "Make a fresh code"}
        </Button>
        {code !== null ? (
          <div className="space-y-2">
            <div className="flex items-start gap-2 rounded-control border border-rule bg-bench p-2.5">
              <code
                data-testid="progress-code"
                className="min-w-0 flex-1 break-all font-mono text-meta-sm text-ink"
              >
                {issued?.code}
              </code>
              <CopyButton value={issued?.code ?? ""} label="progress code" />
            </div>
            <p className="text-meta text-graphite">
              {stale
                ? "You ran more cases since making this code. Make a fresh one to include them."
                : "Send this to your teacher. It lists your runs and the first failing case of each failed run, never your circuit."}
            </p>
          </div>
        ) : null}
      </div>
    </section>
  );
}
