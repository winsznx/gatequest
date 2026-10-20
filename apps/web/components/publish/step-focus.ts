import type { MouseEvent } from "react";

/*
 * Where focus goes inside a wallet transaction's steps. A step's heading takes focus when the step
 * changes, and a control whose own action replaces it within a step hands focus to that heading
 * first, so keyboard and screen reader users never land on <body>.
 */

/** Marks a flow's container and its step heading. */
const FLOW_SELECTOR = "[data-flow-steps]";
const HEADING_SELECTOR = "[data-step-heading]";

/**
 * Focuses a step heading as it mounts, but never takes focus from a control the user moved to
 * outside the flow, as on a page where the flow is not in a dialog. When the control that had
 * focus went away with the old step, focus is on <body>, and the heading is where the user goes on.
 */
export function claimFocus(heading: HTMLElement | null): void {
  if (heading === null) return;
  const active = document.activeElement;
  const flow = heading.closest(FLOW_SELECTOR);
  if (active === null || active === document.body || flow?.contains(active)) {
    heading.focus();
  }
}

/** Moves focus to the heading of the step `from` is in. */
function focusStep(from: Element): void {
  from
    .closest(FLOW_SELECTOR)
    ?.querySelector<HTMLElement>(HEADING_SELECTOR)
    ?.focus();
}

/**
 * A click handler for a control whose action replaces it within the same step, such as Check
 * again: focus moves to the step's heading before the control goes away.
 */
export function keepFocusIn(
  action: () => void,
): (event: MouseEvent<HTMLElement>) => void {
  return (event) => {
    focusStep(event.currentTarget);
    action();
  };
}
