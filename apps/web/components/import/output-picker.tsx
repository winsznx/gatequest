"use client";

import { type CvScopeSummary, IMPORT_LIMITS } from "@gatequest/circuitverse";
import { type ReactElement, useId } from "react";
import { Button } from "@/components/ui/button";
import { cx } from "@/components/ui/class-names";
import { elementName } from "./import-text";
import { scopeTitle } from "./scope-picker";

const { min: MIN_OUTPUTS, max: MAX_OUTPUTS } = IMPORT_LIMITS.outputs;

/** The default pick: every output when the importer can take them all, otherwise none. */
export function defaultOutputs(scope: CvScopeSummary): number[] {
  return scope.outputs.length <= MAX_OUTPUTS
    ? scope.outputs.map((output) => output.index)
    : [];
}

/** Adding appends, so the first output picked is output bit 0. */
export function toggleOutput(
  picked: readonly number[],
  index: number,
): number[] {
  return picked.includes(index)
    ? picked.filter((candidate) => candidate !== index)
    : [...picked, index];
}

interface OutputPickerProps {
  scope: CvScopeSummary;
  /** Output element indexes in output-bit order. */
  value: readonly number[];
  onChange: (next: number[]) => void;
}

/** Picks which CircuitVerse outputs become the imported circuit's output bits, and in what order. */
export function OutputPicker({
  scope,
  value,
  onChange,
}: OutputPickerProps): ReactElement {
  const headingId = useId();
  const full = value.length >= MAX_OUTPUTS;
  const title = scopeTitle(scope);

  return (
    <section
      aria-labelledby={headingId}
      className="min-w-0 rounded-panel border border-rule bg-paper"
    >
      <div className="px-4 pt-4">
        <h2 id={headingId} className="text-h3">
          Outputs
        </h2>
        <p className="mt-1 text-meta text-graphite wrap-anywhere">
          {scope.outputs.length > MAX_OUTPUTS
            ? `${title} has ${scope.outputs.length} outputs. Pick ${MIN_OUTPUTS} or ${MAX_OUTPUTS}. The first one you pick becomes output bit 0.`
            : `${title} has ${scope.outputs.length} outputs. Clear one to import the other on its own.`}
        </p>
      </div>
      <fieldset className="mt-3 min-w-0">
        <legend className="sr-only">Outputs to import</legend>
        <ul className="divide-y divide-rule border-t border-rule">
          {scope.outputs.map((output) => {
            const bit = value.indexOf(output.index);
            const picked = bit >= 0;
            const blocked = !picked && full;
            return (
              <li key={output.index}>
                <label
                  className={cx(
                    "flex items-center gap-3 px-4 py-2.5",
                    blocked
                      ? "cursor-not-allowed text-graphite"
                      : "cursor-pointer hover:bg-tray/60 has-checked:bg-tray",
                  )}
                >
                  <input
                    type="checkbox"
                    checked={picked}
                    disabled={blocked}
                    onChange={() => onChange(toggleOutput(value, output.index))}
                    className="size-4 shrink-0 accent-signal-hi-ink"
                  />
                  <span
                    className="min-w-0 flex-1 truncate"
                    title={output.label ?? undefined}
                  >
                    {elementName("Output", output.index, output.label)}
                  </span>
                  {picked ? (
                    <span className="shrink-0 rounded-chip border border-signal-hi-ink/45 bg-signal-hi/8 px-1.5 text-meta-sm text-ink">
                      Output bit {bit}
                    </span>
                  ) : null}
                </label>
              </li>
            );
          })}
        </ul>
      </fieldset>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
        {value.length === MAX_OUTPUTS ? (
          <Button size="sm" onClick={() => onChange(value.toReversed())}>
            Swap output bits
          </Button>
        ) : null}
        <p className="text-meta text-graphite" aria-live="polite">
          {value.length === 0
            ? "No outputs picked yet."
            : !full
              ? "1 output picked."
              : scope.outputs.length > MAX_OUTPUTS
                ? `${MAX_OUTPUTS} outputs picked. Clear one to pick another.`
                : `${MAX_OUTPUTS} outputs picked.`}
        </p>
      </div>
    </section>
  );
}
