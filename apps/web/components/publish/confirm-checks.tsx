import { type ReactElement, useState } from "react";
import { cx } from "@/components/ui/class-names";
import {
  IconCaution,
  IconFault,
  IconPass,
  type IconProps,
} from "@/components/ui/icons";
import { OUTCOME_WORDS } from "./publish-copy";

type Outcome = "pass" | "fail" | "skipped";

const OUTCOMES: Record<
  Outcome,
  { Icon: (props: IconProps) => ReactElement; tone: string }
> = {
  pass: { Icon: IconPass, tone: "text-pass-ink" },
  fail: { Icon: IconFault, tone: "text-fault-ink" },
  skipped: { Icon: IconCaution, tone: "text-caution-ink" },
};

/** One check a confirmation ran after the receipt: a tape-out's, a processor's or a mint's. */
export interface CheckLine<Id extends string> {
  id: Id;
  outcome: Outcome;
  /** What was compared, and what the chain returned. */
  detail: string;
}

/** "All 6 checks passed", or what passed and what did not. */
function checksSummary(checks: readonly { outcome: Outcome }[]): string {
  const count = (outcome: Outcome): number =>
    checks.filter((check) => check.outcome === outcome).length;
  const passed = count("pass");
  if (passed === checks.length) {
    return checks.length === 1
      ? "The 1 check passed"
      : `All ${checks.length} checks passed`;
  }
  const others = [
    count("fail") > 0 ? `${count("fail")} failed` : null,
    count("skipped") > 0 ? `${count("skipped")} skipped` : null,
  ].filter((part) => part !== null);
  return `${passed} of ${checks.length} passed, ${others.join(" and ")}`;
}

/**
 * What GateQuest compared after the receipt. A summary line leads; the checks, one line each with
 * what passing means, the outcome in words beside its icon and what X Layer returned, open below
 * it, and start open whenever one did not pass.
 */
export function ConfirmChecks<Id extends string>({
  checks,
  titleOf,
}: {
  checks: readonly CheckLine<Id>[];
  titleOf: (id: Id) => string;
}): ReactElement {
  const allPassed = checks.every((check) => check.outcome === "pass");
  const lead = allPassed
    ? OUTCOMES.pass
    : checks.some((check) => check.outcome === "fail")
      ? OUTCOMES.fail
      : OUTCOMES.skipped;
  const [open, setOpen] = useState(!allPassed);
  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="group rounded-control border border-rule"
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-control px-3 py-2.5 text-meta font-medium text-ink hover:bg-tray max-sm:min-h-11 [&::-webkit-details-marker]:hidden">
        <lead.Icon size={18} className={cx("shrink-0", lead.tone)} />
        <span className="flex-1">{checksSummary(checks)}</span>
        <span className="text-graphite">
          <span className="group-open:hidden">Show the checks</span>
          <span className="hidden group-open:inline">Hide the checks</span>
        </span>
      </summary>
      <ul className="divide-y divide-rule border-t border-rule">
        {checks.map((check) => {
          const { Icon, tone } = OUTCOMES[check.outcome];
          return (
            <li key={check.id} className="flex gap-3 px-3 py-2.5">
              <Icon size={18} className={cx("mt-0.5 shrink-0", tone)} />
              <div className="min-w-0 text-meta">
                <p className="text-ink">
                  <span className={cx("font-medium", tone)}>
                    {OUTCOME_WORDS[check.outcome]}:
                  </span>{" "}
                  {titleOf(check.id)}
                </p>
                <p className="mt-0.5 wrap-break-word text-graphite">
                  {check.detail}
                </p>
              </div>
            </li>
          );
        })}
      </ul>
    </details>
  );
}
