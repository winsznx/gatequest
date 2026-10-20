/** Room left between a focused control and the strip, enough for the 2px ring and its offset. */
const FOCUS_GAP_PX = 8;

/**
 * A ref callback for a strip pinned to the bottom of the viewport. While the strip is
 * sticky it publishes its height as html's scroll padding (globals.css), so a control that
 * takes focus scrolls into view above the strip rather than under it. The cleanup runs when
 * the strip unmounts and when Next hides its route in <Activity>, so a hidden page never
 * pads the page on screen.
 */
export function reserveStickyBottom(
  strip: HTMLElement | null,
): (() => void) | undefined {
  if (strip === null) return undefined;
  const root = document.documentElement;
  const update = (): void => {
    if (getComputedStyle(strip).position === "sticky") {
      root.style.setProperty(
        "--sticky-bottom",
        `${strip.offsetHeight + FOCUS_GAP_PX}px`,
      );
    } else {
      root.style.removeProperty("--sticky-bottom");
    }
  };
  // A breakpoint that pins or frees the strip also changes its padding, so this fires then too.
  const observer = new ResizeObserver(update);
  observer.observe(strip);
  return () => {
    observer.disconnect();
    root.style.removeProperty("--sticky-bottom");
  };
}
