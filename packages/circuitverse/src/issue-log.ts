import type { ImportIssue } from "./report";

/**
 * Issues of one code kept in a report before the rest are summed up. A crafted file can
 * break the same rule hundreds of thousands of times, and a list that long helps nobody.
 * A summary line carries its count in `unlisted`, so capping an already capped list only
 * adds the counts up.
 */
export const ISSUES_PER_CODE = 20;

export interface IssueLog {
  push(issue: ImportIssue): void;
  /** Every issue pushed, kept or not. */
  readonly size: number;
  /** The kept issues in push order, then one summary per code that went over the limit. */
  list(): ImportIssue[];
}

export function issueLog(limit: number = ISSUES_PER_CODE): IssueLog {
  const kept: ImportIssue[] = [];
  const perCode = new Map<string, number>();
  const overflow = new Map<string, ImportIssue>();
  const overflowCount = new Map<string, number>();
  let size = 0;
  return {
    push(issue) {
      if (issue.unlisted !== undefined) {
        size += issue.unlisted;
        if (!overflow.has(issue.code)) overflow.set(issue.code, issue);
        overflowCount.set(
          issue.code,
          (overflowCount.get(issue.code) ?? 0) + issue.unlisted,
        );
        return;
      }
      size += 1;
      const seen = perCode.get(issue.code) ?? 0;
      perCode.set(issue.code, seen + 1);
      if (seen < limit) {
        kept.push(issue);
        return;
      }
      if (!overflow.has(issue.code)) overflow.set(issue.code, issue);
      overflowCount.set(issue.code, (overflowCount.get(issue.code) ?? 0) + 1);
    },
    get size() {
      return size;
    },
    list() {
      const summaries = [...overflow].map(([code, first]): ImportIssue => {
        const unlisted = overflowCount.get(code) ?? 0;
        return {
          code: first.code,
          severity: first.severity,
          message: notListed(unlisted),
          unlisted,
        };
      });
      return [...kept, ...summaries];
    },
  };
}

export function notListed(rest: number): string {
  const amount = rest.toLocaleString("en-US");
  return rest === 1
    ? "1 more issue of this kind is not listed."
    : `${amount} more issues of this kind are not listed.`;
}

/** The same issues held to `limit` per code, with the rest summed up. */
export function capIssues(
  issues: readonly ImportIssue[],
  limit: number = ISSUES_PER_CODE,
): ImportIssue[] {
  const log = issueLog(limit);
  for (const issue of issues) log.push(issue);
  return log.list();
}
