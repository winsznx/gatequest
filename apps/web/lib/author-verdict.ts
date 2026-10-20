import type { Address } from "@gatequest/tapeout";

/**
 * Who taped a parent circuit's REF children out, compared with who taped out the parent. Authors
 * come from TapedOut logs pinned offline, since the browser reads no logs, so a child without a
 * pinned author, or a parent without one, is never counted as another author's work. The workshop
 * and the module page both decide the cross-author label with this, so they always agree.
 */
export type AuthorVerdict =
  /** Every child has a pinned author, and none is the parent's. */
  | "other-authors"
  /** At least one child was taped out by the parent's own author. */
  | "same-author"
  /** The parent or at least one child has no pinned author, or it REFs nothing. */
  | "unknown";

export function authorVerdict(
  parentAuthor: Address | null,
  childAuthors: readonly (Address | null)[],
): AuthorVerdict {
  if (parentAuthor === null || childAuthors.length === 0) return "unknown";
  if (childAuthors.some((author) => author === null)) return "unknown";
  return childAuthors.some(
    (author) =>
      author !== null && author.toLowerCase() === parentAuthor.toLowerCase(),
  )
    ? "same-author"
    : "other-authors";
}
