/**
 * Freezes a value and everything reachable from it. Content is shared by every screen that imports
 * it, so a stray mutation throws instead of silently changing a mission or a pinned module.
 */
export function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
