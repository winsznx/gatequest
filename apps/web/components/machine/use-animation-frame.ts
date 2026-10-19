import { useEffect, useEffectEvent } from "react";

// A long gap (tab restored, debugger pause) must not teleport parcels across the belt.
const MAX_FRAME_MS = 64;

/** Runs onFrame on every animation frame while active, with the clamped time since the last frame. */
export function useAnimationFrame(
  onFrame: (deltaMs: number, now: number) => void,
  active: boolean,
): void {
  const frame = useEffectEvent(onFrame);

  useEffect(() => {
    if (!active) return;
    let handle = 0;
    let previous: number | null = null;
    const tick = (now: number): void => {
      const delta =
        previous === null ? 0 : Math.min(now - previous, MAX_FRAME_MS);
      previous = now;
      frame(delta, now);
      handle = requestAnimationFrame(tick);
    };
    handle = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(handle);
  }, [active]);
}
