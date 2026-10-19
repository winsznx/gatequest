import { useSyncExternalStore } from "react";

export interface ClockReading {
  epoch: number;
  perf: number;
}

const TICK_MS = 100;
const listeners = new Set<() => void>();
let reading: ClockReading | null = null;
let timer: ReturnType<typeof setInterval> | undefined;

function sample(): ClockReading {
  return { epoch: Date.now(), perf: performance.now() };
}

function tick(): void {
  reading = sample();
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (timer === undefined) {
    reading = sample();
    timer = setInterval(tick, TICK_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

const stayIdle = (): void => undefined;

function subscribeIdle(): () => void {
  return stayIdle;
}

function getSnapshot(): ClockReading | null {
  return reading;
}

function getServerSnapshot(): null {
  return null;
}

/** A shared 100ms clock that only runs while some caller is active. Null on the server. */
export function useClock(active: boolean): ClockReading | null {
  const value = useSyncExternalStore(
    active ? subscribe : subscribeIdle,
    getSnapshot,
    getServerSnapshot,
  );
  return active ? value : null;
}

/**
 * ChainRead.startedAt comes from the caller's clock, which ChainEvaluation documents as
 * either Date.now() or performance.now(). Epoch milliseconds are above 1e11; a page-relative
 * timestamp would need three years of uptime to get there.
 */
export function elapsedSince(startedAt: number, clock: ClockReading): number {
  const now = startedAt > 1e11 ? clock.epoch : clock.perf;
  return Math.max(0, now - startedAt);
}
