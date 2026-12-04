/**
 * An id → entity index for a store array, built once per array *identity* and
 * shared by every caller.
 *
 * Per-row store selectors like `s.assets.find((a) => a.id === id)` re-run on
 * every store change, so N rows cost O(N × store size) per change — e.g. one
 * click in the media library ran a full asset scan in every schedule
 * thumbnail. Selecting `indexById(s.assets).get(id)` instead builds the map
 * once per new array (stores replace the array on change and keep it
 * otherwise), after which each row's lookup is O(1).
 *
 * Weakly keyed, so replaced arrays and their indexes are collected. Pure.
 */
const indexes = new WeakMap<readonly unknown[], Map<string, unknown>>()

export function indexById<T extends { id: string }>(
  list: readonly T[]
): ReadonlyMap<string, T> {
  let index = indexes.get(list) as Map<string, T> | undefined
  if (!index) {
    index = new Map()
    // First occurrence wins, matching `Array.prototype.find`.
    for (const item of list) if (!index.has(item.id)) index.set(item.id, item)
    indexes.set(list, index)
  }
  return index
}
