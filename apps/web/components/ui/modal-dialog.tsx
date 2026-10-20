"use client";

import { type ReactElement, type ReactNode, useId } from "react";
import { cx } from "./class-names";
import { IconButton } from "./icon-button";
import { IconClose } from "./icons";

/** Opens the dialog modally on mount and closes it on unmount; module-level, so React never swaps it. */
function showModally(
  dialog: HTMLDialogElement | null,
): (() => void) | undefined {
  if (dialog === null) return undefined;
  dialog.showModal();
  // The element marked data-dialog-focus, such as the current step's heading, takes focus first.
  dialog.querySelector<HTMLElement>("[data-dialog-focus]")?.focus();
  return () => dialog.close();
}

/**
 * Focuses an element as it mounts, such as the heading of a step that replaces the previous one,
 * so keyboard and screen reader users continue from where they now are. Inside a dialog that is
 * still opening the element can't take focus yet; the dialog focuses it once it is shown.
 */
export function focusOnMount(element: HTMLElement | null): void {
  element?.focus();
}

export interface ModalDialogProps {
  title: ReactNode;
  /** Asked to close: Escape, the close button, or the browser closing the dialog itself. */
  onClose: () => void;
  children: ReactNode;
  className?: string;
}

/**
 * A modal dialog on the browser's own <dialog>: the page behind it is inert, Escape and the close
 * button ask onClose, and the browser puts focus back where it was when the dialog closes. Render
 * it only while it is open; it opens when it mounts.
 *
 * It hangs from near the top of the viewport rather than being centred, so its title stays put
 * while the steps inside it grow and shrink. The title is a quiet line naming the task; the step
 * inside carries the visible heading. Content can mark its last part sticky inside the body
 * (`in-data-dialog-body:`), so buttons stay in view while a long step scrolls.
 */
export function ModalDialog({
  title,
  onClose,
  children,
  className,
}: ModalDialogProps): ReactElement {
  const titleId = useId();
  return (
    <dialog
      ref={showModally}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={onClose}
      className={cx(
        "mx-auto mt-[min(8dvh,4rem)] mb-auto max-h-[calc(100dvh-min(8dvh,4rem)-1rem)] w-[min(42rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-panel border border-rule bg-paper p-0 text-ink shadow-lift backdrop:bg-black/50 open:flex",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-4 border-b border-rule py-3 pr-3 pl-5">
        <h2 id={titleId} className="text-control font-medium text-graphite">
          {title}
        </h2>
        <IconButton label="Close" tooltip={false} size="md" onClick={onClose}>
          <IconClose />
        </IconButton>
      </div>
      <div
        data-dialog-body=""
        className="min-h-0 flex-1 overflow-y-auto px-5 pt-5 pb-6"
      >
        {children}
      </div>
    </dialog>
  );
}
