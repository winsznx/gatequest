"use client";

import { type ReactElement, useEffect, useRef, useState } from "react";
import { Button } from "./button";
import { IconButton } from "./icon-button";
import { IconCaution, IconCheck, IconCopy } from "./icons";

type CopyResult = "copied" | "blocked";
type CopyStatus = "idle" | CopyResult;

const RESET_AFTER_MS: Record<CopyResult, number> = {
  copied: 1600,
  blocked: 6000,
};

const ANNOUNCEMENTS: Record<CopyStatus, string> = {
  idle: "",
  copied: "Copied",
  blocked: "The browser blocked copying. Select the value and copy it by hand.",
};

async function writeToClipboard(text: string): Promise<CopyResult> {
  if (!window.isSecureContext || navigator.clipboard === undefined) {
    return "blocked";
  }
  try {
    await navigator.clipboard.writeText(text);
    return "copied";
  } catch {
    return "blocked";
  }
}

export interface CopyButtonProps {
  value: string;
  /** What is copied, in lower case: "processor address", "calldata". */
  label: string;
  /** "icon" for inline values, "text" when there is room for a word. */
  variant?: "icon" | "text";
  size?: "sm" | "md";
  className?: string;
}

export function CopyButton({
  value,
  label,
  variant = "icon",
  size = "sm",
  className,
}: CopyButtonProps): ReactElement {
  const [status, setStatus] = useState<CopyStatus>("idle");
  const resetTimer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(resetTimer.current), []);

  async function copy(): Promise<void> {
    window.clearTimeout(resetTimer.current);
    const result = await writeToClipboard(value);
    setStatus(result);
    resetTimer.current = window.setTimeout(
      () => setStatus("idle"),
      RESET_AFTER_MS[result],
    );
  }

  const icon =
    status === "copied" ? (
      <IconCheck />
    ) : status === "blocked" ? (
      <IconCaution />
    ) : (
      <IconCopy />
    );

  return (
    <>
      {variant === "icon" ? (
        <IconButton
          label={`Copy ${label}`}
          size={size}
          tooltip={
            status === "copied"
              ? "Copied"
              : status === "blocked"
                ? "Copy blocked. Select the value and copy it by hand."
                : `Copy ${label}`
          }
          data-status={status}
          onClick={() => void copy()}
          className={className}
        >
          {icon}
        </IconButton>
      ) : (
        <Button
          size={size}
          icon={icon}
          data-status={status}
          onClick={() => void copy()}
          className={className}
        >
          {status === "copied"
            ? "Copied"
            : status === "blocked"
              ? "Copy blocked"
              : "Copy"}
          <span className="sr-only"> {label}</span>
        </Button>
      )}
      <output aria-live="polite" className="sr-only">
        {ANNOUNCEMENTS[status]}
      </output>
    </>
  );
}
