"use client";

import { MISSIONS, type MissionId } from "@gatequest/content";
import { type FormEvent, type ReactElement, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { ButtonLink } from "@/components/ui/button-link";
import { cx } from "@/components/ui/class-names";
import { CopyButton } from "@/components/ui/copy-button";
import { IconPass, IconPlus } from "@/components/ui/icons";
import { Notice } from "@/components/ui/notice";
import { Panel } from "@/components/ui/panel";
import {
  addProgressCode,
  assignmentPath,
  classCsv,
  cleanText,
  MAX_CLASS_NAME,
  type MissionSummary,
  newClassCode,
  orderMissions,
  summarizeClass,
  type TeacherClass,
} from "@/lib/classroom";
import {
  deleteTeacherClass,
  saveTeacherClass,
  useTeacherClasses,
} from "@/lib/classroom-store";
import {
  formatDue,
  missionById,
  rowLabel,
  TEXT_FIELD_CLASS,
} from "./mission-rows";

/**
 * The teacher's studio. Classes, and the progress codes students hand in, live only in this
 * browser: there is no GateQuest account or server behind it.
 */
export function TeacherStudio(): ReactElement {
  const classes = useTeacherClasses();
  const [selectedCode, setSelectedCode] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  if (classes === null) {
    return (
      <div
        aria-hidden="true"
        className="mt-10 min-h-80 rounded-panel border border-dashed border-rule"
      />
    );
  }

  const selected =
    classes.find((entry) => entry.code === selectedCode) ?? classes[0] ?? null;
  const showForm = creating || classes.length === 0;

  return (
    <div className="mt-10 grid gap-6 lg:grid-cols-[minmax(16rem,1fr)_minmax(0,3fr)]">
      <aside className="min-w-0 space-y-4" aria-label="Your classes">
        {classes.length > 0 ? (
          <nav aria-label="Classes">
            <ul className="space-y-1.5">
              {classes.map((entry) => {
                const current = !showForm && entry.code === selected?.code;
                return (
                  <li key={entry.code}>
                    <button
                      type="button"
                      aria-current={current ? "true" : undefined}
                      onClick={() => {
                        setSelectedCode(entry.code);
                        setCreating(false);
                      }}
                      className={cx(
                        "flex w-full min-w-0 flex-col items-start rounded-control border px-3 py-2.5 text-left transition-colors duration-150",
                        current
                          ? "border-signal-hi-ink bg-paper"
                          : "border-rule bg-paper hover:border-graphite",
                      )}
                    >
                      <span className="w-full truncate text-control text-ink">
                        {entry.name}
                      </span>
                      <span className="text-meta text-graphite">
                        <span className="font-mono">{entry.code}</span>,{" "}
                        {studentCount(Object.keys(entry.students).length)}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </nav>
        ) : null}
        {classes.length > 0 && !creating ? (
          <Button icon={<IconPlus />} onClick={() => setCreating(true)}>
            New class
          </Button>
        ) : null}
        <PrivacyNote />
      </aside>

      <div className="min-w-0">
        {showForm ? (
          <NewClassForm
            first={classes.length === 0}
            onCancel={classes.length > 0 ? () => setCreating(false) : undefined}
            onCreated={(code) => {
              setSelectedCode(code);
              setCreating(false);
            }}
          />
        ) : selected !== null ? (
          <ClassDashboard
            key={selected.code}
            teacherClass={selected}
            onDeleted={() => setSelectedCode(null)}
          />
        ) : null}
      </div>
    </div>
  );
}

function studentCount(count: number): string {
  return count === 1 ? "1 student" : `${count} students`;
}

function PrivacyNote(): ReactElement {
  return (
    <p className="text-meta text-graphite">
      Classes and progress codes are stored in this browser only. GateQuest has
      no account or server that sees them, so clearing site data deletes them.
      Export a CSV to keep a copy.
    </p>
  );
}

// ----------------------------------------------------------------- new class

function NewClassForm({
  first,
  onCancel,
  onCreated,
}: {
  first: boolean;
  onCancel?: () => void;
  onCreated: (code: string) => void;
}): ReactElement {
  const id = useId();
  const [name, setName] = useState("");
  const [missions, setMissions] = useState<MissionId[]>(
    MISSIONS.slice(0, 2).map((mission) => mission.id),
  );
  const [due, setDue] = useState("");
  const [error, setError] = useState<string | null>(null);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const cleanName = cleanText(name, MAX_CLASS_NAME);
    if (cleanName === "") {
      setError("Give the class a name your students will recognise.");
      return;
    }
    if (missions.length === 0) {
      setError("Pick at least one mission to assign.");
      return;
    }
    const code = newClassCode();
    const saved = saveTeacherClass({
      code,
      name: cleanName,
      missions: orderMissions(missions),
      due: due === "" ? null : due,
      createdAt: new Date().toISOString(),
      students: {},
    });
    if (!saved) {
      setError(
        "This browser would not save the class. Allow site data for GateQuest and try again.",
      );
      return;
    }
    onCreated(code);
  }

  return (
    <Panel
      title={first ? "Make your first class" : "New class"}
      description="You get a link to send your students. It opens the first mission with the class attached, and asks for nothing but a nickname."
    >
      <form onSubmit={submit} className="max-w-measure space-y-5" noValidate>
        <div>
          <label htmlFor={`${id}-name`} className="text-control text-ink">
            Class name
          </label>
          <input
            id={`${id}-name`}
            value={name}
            maxLength={MAX_CLASS_NAME}
            onChange={(event) => setName(event.target.value)}
            placeholder="Digital logic, period 3"
            autoComplete="off"
            className={TEXT_FIELD_CLASS}
          />
        </div>
        <fieldset>
          <legend className="text-control text-ink">Missions to assign</legend>
          <ul className="mt-2 grid gap-1.5 sm:grid-cols-2">
            {MISSIONS.map((mission) => {
              const checked = missions.includes(mission.id);
              return (
                <li key={mission.id}>
                  <label
                    className={cx(
                      "flex h-full cursor-pointer items-start gap-3 rounded-control border px-3 py-2.5 transition-colors duration-150",
                      checked
                        ? "border-signal-hi-ink bg-paper"
                        : "border-rule bg-paper hover:border-graphite",
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setMissions((current) =>
                          checked
                            ? current.filter(
                                (idInList) => idInList !== mission.id,
                              )
                            : [...current, mission.id],
                        )
                      }
                      className="mt-0.5 size-4 shrink-0 accent-signal-hi-ink"
                    />
                    <span className="min-w-0">
                      <span className="block text-control text-ink">
                        {mission.order}. {mission.title}
                      </span>
                      <span className="block text-meta text-graphite">
                        {mission.summary}
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </fieldset>
        {error ? <Notice tone="fault" live title={error} /> : null}
        <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
          <div className="max-w-56">
            <label htmlFor={`${id}-due`} className="text-control text-ink">
              Due date <span className="text-graphite">(optional)</span>
            </label>
            <input
              id={`${id}-due`}
              type="date"
              value={due}
              onChange={(event) => setDue(event.target.value)}
              className={TEXT_FIELD_CLASS}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary">
              Make class
            </Button>
            {onCancel ? (
              <Button variant="quiet" onClick={onCancel}>
                Cancel
              </Button>
            ) : null}
          </div>
        </div>
      </form>
    </Panel>
  );
}

// ----------------------------------------------------------------- one class

interface AddOutcome {
  tone: "pass" | "fault";
  text: string;
}

function ClassDashboard({
  teacherClass,
  onDeleted,
}: {
  teacherClass: TeacherClass;
  onDeleted: () => void;
}): ReactElement {
  const id = useId();
  const [codes, setCodes] = useState("");
  const [outcomes, setOutcomes] = useState<AddOutcome[]>([]);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [origin] = useState(() =>
    typeof window === "undefined" ? "" : window.location.origin,
  );

  const link = `${origin}${assignmentPath(teacherClass)}`;
  const summaries = summarizeClass(teacherClass);
  const students = Object.values(teacherClass.students).sort((a, b) =>
    a.pseudonym.localeCompare(b.pseudonym),
  );

  function addCodes(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const pasted = codes
      .split(/\s*\n\s*|\s+(?=GQP1\.)/)
      .map((line) => line.trim())
      .filter((line) => line !== "");
    if (pasted.length === 0) {
      setOutcomes([
        { tone: "fault", text: "Paste at least one progress code first." },
      ]);
      return;
    }
    let current = teacherClass;
    const results: AddOutcome[] = [];
    for (const code of pasted) {
      const added = addProgressCode(current, code);
      if (added.ok) {
        current = added.next;
        results.push({
          tone: "pass",
          text: added.replaced
            ? `Updated ${added.pseudonym} with a newer code.`
            : `Added ${added.pseudonym}.`,
        });
      } else {
        results.push({ tone: "fault", text: added.reason });
      }
    }
    if (current !== teacherClass && !saveTeacherClass(current)) {
      results.push({
        tone: "fault",
        text: "This browser would not save the codes. Allow site data for GateQuest and try again.",
      });
    } else if (results.every((result) => result.tone === "pass")) {
      setCodes("");
    }
    setOutcomes(results);
  }

  function exportCsv(): void {
    const url = URL.createObjectURL(
      new Blob([classCsv(teacherClass)], { type: "text/csv;charset=utf-8" }),
    );
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `gatequest-${teacherClass.code}-progress.csv`;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <div className="min-w-0">
          <h2 className="text-h2">{teacherClass.name}</h2>
          <p className="mt-1 text-meta text-graphite">
            Class{" "}
            <span className="font-mono text-ink">{teacherClass.code}</span>,{" "}
            {studentCount(students.length)}
            {teacherClass.due === null
              ? null
              : `, due ${formatDue(teacherClass.due)}`}
          </p>
        </div>
      </header>

      <Panel
        title="Assignment link"
        description="Send this to the class. It carries the class code, name, missions and due date, and nothing about any student."
      >
        <div className="flex items-start gap-2 rounded-control border border-rule bg-bench p-2.5">
          <code
            data-testid="assignment-link"
            className="min-w-0 flex-1 break-all font-mono text-meta text-ink"
          >
            {link}
          </code>
          <CopyButton value={link} label="assignment link" />
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <ButtonLink
            href={assignmentPath(teacherClass)}
            size="sm"
            target="_blank"
            rel="noopener"
          >
            Open as a student
          </ButtonLink>
        </div>
      </Panel>

      <Panel
        title="Add progress codes"
        description="Students make a code under the mission brief once they have a nickname. Paste one or more, one per line. A newer code from the same nickname replaces the older one."
      >
        <form onSubmit={addCodes} className="space-y-3">
          <label htmlFor={`${id}-codes`} className="sr-only">
            Progress codes
          </label>
          <textarea
            id={`${id}-codes`}
            value={codes}
            onChange={(event) => setCodes(event.target.value)}
            rows={4}
            spellCheck={false}
            placeholder="GQP1.…"
            className="w-full rounded-control border border-rule bg-paper p-3 font-mono text-meta text-ink transition-colors duration-150 placeholder:text-graphite hover:border-graphite/60"
          />
          <Button type="submit" variant="primary">
            Add codes
          </Button>
          {outcomes.length > 0 ? (
            <ul aria-live="polite" className="space-y-1 text-meta">
              {outcomes.map((outcome, index) => (
                <li
                  // Outcomes are replaced as a whole on each submit, never reordered.
                  // biome-ignore lint/suspicious/noArrayIndexKey: see above
                  key={index}
                  className={
                    outcome.tone === "pass" ? "text-pass-ink" : "text-fault-ink"
                  }
                >
                  {outcome.text}
                </li>
              ))}
            </ul>
          ) : null}
        </form>
      </Panel>

      {students.length === 0 ? (
        <Notice tone="info" title="No progress codes yet.">
          Once students have worked on the missions, ask each of them for the
          progress code under the mission brief and paste it above. This page
          shows only what those codes contain.
        </Notice>
      ) : (
        <>
          <section aria-labelledby={`${id}-missions`} className="space-y-3">
            <div>
              <h3 id={`${id}-missions`} className="text-h3">
                By mission
              </h3>
              <p className="mt-1 max-w-measure text-meta text-graphite">
                Activity is not mastery. A pass means a student's circuit gave
                the right output on every case at least once, not that they can
                explain why. The failing cases show where to start a
                conversation.
              </p>
            </div>
            <div className="grid gap-4 md:grid-cols-2">
              {summaries.map((summary) => (
                <MissionCard key={summary.missionId} summary={summary} />
              ))}
            </div>
          </section>

          <section aria-labelledby={`${id}-students`} className="space-y-3">
            <h3 id={`${id}-students`} className="text-h3">
              Students
            </h3>
            <div className="overflow-x-auto rounded-panel border border-rule bg-paper">
              <table className="w-full min-w-[32rem] text-left text-meta">
                <thead className="border-b border-rule text-graphite">
                  <tr>
                    <th scope="col" className="px-4 py-2.5 font-medium">
                      Nickname
                    </th>
                    {teacherClass.missions.map((missionId) => (
                      <th
                        key={missionId}
                        scope="col"
                        className="px-4 py-2.5 font-medium"
                      >
                        {missionById(missionId)?.title ?? missionId}
                      </th>
                    ))}
                    <th scope="col" className="px-4 py-2.5 font-medium">
                      Code made
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {students.map((student) => (
                    <tr
                      key={student.pseudonym}
                      className="border-b border-rule last:border-b-0"
                    >
                      <th
                        scope="row"
                        className="px-4 py-2.5 font-medium text-ink"
                      >
                        {student.pseudonym}
                      </th>
                      {teacherClass.missions.map((missionId) => {
                        const progress = student.missions[missionId];
                        return (
                          <td key={missionId} className="px-4 py-2.5">
                            {progress === undefined || progress.runs === 0 ? (
                              <span className="text-graphite">No runs</span>
                            ) : progress.completed ? (
                              <span className="inline-flex items-center gap-1 text-pass-ink">
                                <IconPass className="size-3.5" />
                                <span>
                                  Passed
                                  <span className="text-graphite">{`, ${runCount(progress.runs)}`}</span>
                                </span>
                              </span>
                            ) : (
                              <span className="text-caution-ink">
                                Not yet
                                <span className="text-graphite">{`, ${runCount(progress.runs)}`}</span>
                              </span>
                            )}
                          </td>
                        );
                      })}
                      <td className="px-4 py-2.5 text-graphite">
                        {new Date(student.issuedAt).toLocaleString(undefined, {
                          dateStyle: "medium",
                          timeStyle: "short",
                        })}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      <div className="flex flex-wrap items-center gap-2 border-t border-rule pt-5">
        <Button onClick={exportCsv} disabled={students.length === 0}>
          Export CSV
        </Button>
        {confirmingDelete ? (
          <>
            <span className="text-meta text-fault-ink">
              Delete {teacherClass.name} and its {studentCount(students.length)}{" "}
              from this browser?
            </span>
            <Button
              onClick={() => {
                deleteTeacherClass(teacherClass.code);
                onDeleted();
              }}
            >
              Delete class
            </Button>
            <Button variant="quiet" onClick={() => setConfirmingDelete(false)}>
              Keep it
            </Button>
          </>
        ) : (
          <Button variant="quiet" onClick={() => setConfirmingDelete(true)}>
            Reset class
          </Button>
        )}
      </div>
    </div>
  );
}

function runCount(runs: number): string {
  return runs === 1 ? "1 run" : `${runs} runs`;
}

function MissionCard({ summary }: { summary: MissionSummary }): ReactElement {
  const mission = missionById(summary.missionId);
  const failures = summary.commonFailures.slice(0, 3);
  const most = failures[0]?.count ?? 0;
  return (
    <article className="min-w-0 rounded-panel border border-rule bg-paper p-4 md:p-5">
      <h4 className="text-control font-semibold text-ink">
        {mission ? `${mission.order}. ${mission.title}` : summary.missionId}
      </h4>
      <p className="mt-2 flex items-baseline gap-2">
        <span className="text-h2 tabular-nums text-ink">
          {summary.completed}
          <span className="text-h3 text-graphite">/{summary.students}</span>
        </span>
        <span className="text-meta text-graphite">passed every case</span>
      </p>
      <p className="text-meta text-graphite">
        {summary.started} started, {runCount(summary.runs)} in all
      </p>
      {failures.length > 0 && mission ? (
        <div className="mt-4">
          <p className="text-meta font-medium text-ink">
            Most common first failing case
          </p>
          <ul className="mt-2 space-y-2">
            {failures.map((failure) => (
              <li key={failure.row} className="text-meta">
                <div className="flex justify-between gap-3">
                  <span className="font-mono text-ink">
                    {rowLabel(mission, failure.row)}
                  </span>
                  <span className="shrink-0 tabular-nums text-graphite">
                    {failure.count === 1 ? "1 run" : `${failure.count} runs`}
                  </span>
                </div>
                <div
                  aria-hidden="true"
                  className="mt-1 h-1.5 rounded-chip bg-tray"
                >
                  <div
                    className="h-full rounded-chip bg-caution"
                    style={{ width: `${(failure.count / most) * 100}%` }}
                  />
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </article>
  );
}
