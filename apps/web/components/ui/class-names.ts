export type ClassValue = string | false | null | undefined;

/**
 * Joins class names and drops falsy parts. It does not resolve Tailwind conflicts,
 * so a className passed to a primitive should add to its classes, not fight them.
 */
export function cx(...parts: ClassValue[]): string {
  return parts.filter(Boolean).join(" ");
}
