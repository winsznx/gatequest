"use client";

import type { CvScopeSummary, ImportIssue } from "@gatequest/circuitverse";
import { type ReactElement, useId } from "react";
import { cx } from "@/components/ui/class-names";
import { IconFault } from "@/components/ui/icons";
import { GATE_TYPES, plural } from "./import-text";

/** Longer lists of reasons fold the rest behind a disclosure. */
const REASONS_SHOWN = 3;

export function scopeTitle(scope: { id: string; name: string }): string {
  return scope.name.trim() === "" ? `Untitled circuit ${scope.id}` : scope.name;
}

function gateCount(scope: CvScopeSummary): number {
  return scope.elements
    .filter((element) => GATE_TYPES.has(element.type))
    .reduce((sum, element) => sum + element.count, 0);
}

function summaryOf(scopes: readonly CvScopeSummary[]): string {
  const supported = scopes.filter((scope) => scope.supported).length;
  if (scopes.length === 1) {
    return supported === 1
      ? "This file has 1 circuit."
      : "This file has 1 circuit, and GateQuest can't import it yet.";
  }
  if (supported === 0) {
    return `This file has ${scopes.length} circuits. None of them can be imported yet.`;
  }
  return `This file has ${scopes.length} circuits. ${supported} of them can be imported.`;
}

function Reasons({
  id,
  reasons,
}: {
  id: string;
  reasons: readonly ImportIssue[];
}): ReactElement {
  const shown = reasons.slice(0, REASONS_SHOWN);
  const folded = reasons.slice(REASONS_SHOWN);
  return (
    <div id={id} className="pr-4 pb-3 pl-11 text-meta">
      <p className="flex items-center gap-1.5 font-medium text-fault-ink">
        <IconFault size={14} className="shrink-0" />
        Can&apos;t be imported yet
      </p>
      <ul className="mt-1 list-disc space-y-1 pl-4 text-graphite wrap-anywhere">
        {shown.map((reason, index) => (
          <li key={`${index}:${reason.code}`}>{reason.message}</li>
        ))}
      </ul>
      {folded.length > 0 ? (
        <details className="mt-1 text-graphite">
          <summary className="cursor-pointer rounded-chip text-ink">
            Show {plural(folded.length, "more reason")}
          </summary>
          <ul className="mt-1 list-disc space-y-1 pl-4 wrap-anywhere">
            {folded.map((reason, index) => (
              <li key={`${index}:${reason.code}`}>{reason.message}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

interface ScopePickerProps {
  scopes: readonly CvScopeSummary[];
  value: string | null;
  onChange: (scopeId: string) => void;
}

/**
 * One row per circuit (CircuitVerse tab) in the file. Circuits the importer refuses stay in
 * the list, disabled, with the importer's reasons.
 */
export function ScopePicker({
  scopes,
  value,
  onChange,
}: ScopePickerProps): ReactElement {
  const groupName = useId();
  const headingId = useId();
  const reasonsId = useId();

  return (
    <section
      aria-labelledby={headingId}
      // Clips the selected row's fill to the panel's rounded corners.
      className="min-w-0 overflow-hidden rounded-panel border border-rule bg-paper"
    >
      <div className="px-4 pt-4">
        <h2 id={headingId} className="text-h3">
          Circuit
        </h2>
        <p className="mt-1 text-meta text-graphite">{summaryOf(scopes)}</p>
      </div>
      <fieldset className="mt-3 min-w-0">
        <legend className="sr-only">Circuit to import</legend>
        <ul className="divide-y divide-rule border-t border-rule">
          {scopes.map((scope, position) => {
            const describedBy = scope.supported
              ? undefined
              : `${reasonsId}-${position}`;
            return (
              <li key={scope.id}>
                <label
                  className={cx(
                    "flex gap-3 px-4 py-3",
                    scope.supported
                      ? "cursor-pointer hover:bg-tray/60 has-checked:bg-tray"
                      : "cursor-not-allowed",
                  )}
                >
                  <input
                    type="radio"
                    name={groupName}
                    value={scope.id}
                    checked={value === scope.id}
                    disabled={!scope.supported}
                    aria-describedby={describedBy}
                    onChange={() => onChange(scope.id)}
                    className="mt-1 size-4 shrink-0 accent-signal-hi-ink"
                  />
                  <span className="min-w-0 flex-1">
                    <span
                      className={cx(
                        "block font-medium wrap-anywhere",
                        scope.supported ? "text-ink" : "text-graphite",
                      )}
                    >
                      {scopeTitle(scope)}
                    </span>
                    <span className="block text-meta text-graphite">
                      {plural(scope.inputs.length, "input")},{" "}
                      {plural(scope.outputs.length, "output")},{" "}
                      {plural(gateCount(scope), "gate")}
                    </span>
                  </span>
                </label>
                {describedBy ? (
                  <Reasons id={describedBy} reasons={scope.reasons} />
                ) : null}
              </li>
            );
          })}
        </ul>
      </fieldset>
    </section>
  );
}
