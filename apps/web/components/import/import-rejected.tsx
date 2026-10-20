import type { ImportReport } from "@gatequest/circuitverse";
import type { ReactElement } from "react";
import { Notice } from "@/components/ui/notice";
import { ImportReportPanel } from "./import-report-panel";

interface ImportRejectedProps {
  report: ImportReport;
  /** The circuit's name as the picker shows it. */
  title: string;
}

/** A selection the importer refused: its errors first, then what it did read. */
export function ImportRejected({
  report,
  title,
}: ImportRejectedProps): ReactElement {
  const errors = report.issues.filter((issue) => issue.severity === "error");
  return (
    <div className="space-y-6">
      <Notice
        tone="fault"
        live
        title={`This selection from ${title} can't be imported.`}
      >
        <ul className="mt-1 list-disc space-y-1 pl-4 wrap-anywhere">
          {errors.map((issue, position) => (
            // Issues have no id; the importer reports them in a fixed order.
            <li key={`${position}:${issue.code}`}>{issue.message}</li>
          ))}
        </ul>
      </Notice>
      <ImportReportPanel report={report} circuit={null} />
    </div>
  );
}
