import { useSyncExternalStore } from "react";

const stayIdle = (): void => undefined;

function subscribeToNothing(): () => void {
  return stayIdle;
}

function onClient(): boolean {
  return true;
}

function onServer(): boolean {
  return false;
}

/**
 * False on the server and during hydration, true afterwards and on client navigations.
 * Browser-only data (saved drafts, the import hand-off) is read once this is true, so
 * the server HTML and the hydrated HTML always agree.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(subscribeToNothing, onClient, onServer);
}

const subscribers = new Map<string, (onChange: () => void) => () => void>();

/** One stable subscribe function per query, so React keeps the same subscription across renders. */
function subscriberFor(query: string): (onChange: () => void) => () => void {
  let subscribe = subscribers.get(query);
  if (subscribe === undefined) {
    subscribe = (onChange) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    };
    subscribers.set(query, subscribe);
  }
  return subscribe;
}

function unknownOnServer(): null {
  return null;
}

/** Whether `query` matches; null on the server and during hydration, when no viewport exists yet. */
export function useMediaQuery(query: string): boolean | null {
  return useSyncExternalStore(
    subscriberFor(query),
    () => window.matchMedia(query).matches,
    unknownOnServer,
  );
}
