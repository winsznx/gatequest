import type { ExportFile } from "@/lib/draft-storage";

/** Hands the file to the browser's download flow. Call from a click handler. */
export function downloadFile(file: ExportFile): void {
  const url = URL.createObjectURL(
    new Blob([file.contents], { type: "application/json" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = file.fileName;
  document.body.append(link);
  link.click();
  link.remove();
  // Some browsers start reading the blob after click() returns.
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
