/**
 * Quick-add display order: most-recently-created first.
 *
 * Song and presentation stores append new entries to the end of their arrays,
 * so raw insertion order is oldest→newest. The quick-add Slides and Songs tabs
 * want the same order the Media tab uses (`lib/media/ordering.ts`) — a freshly
 * created or imported item lands at the top where the operator is looking.
 *
 * `createdAt` ties (a bulk import stamping one `Date.now()`) fall back to
 * insertion order via the stable sort, so a batch keeps its picked order while
 * still sitting above everything older.
 */
export function byCreatedDesc<T extends { createdAt: number }>(
  a: T,
  b: T
): number {
  return b.createdAt - a.createdAt
}

/** Return a new array ordered most-recently-created first (non-mutating). */
export function sortByCreatedDesc<T extends { createdAt: number }>(
  items: readonly T[]
): T[] {
  return [...items].sort(byCreatedDesc)
}
