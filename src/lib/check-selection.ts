/**
 * Checkbox multi-selection over a visible, ordered list of ids — the library
 * grids' "check items, then act on them in bulk" model (the presentation grid;
 * the media grid follows the same rules in its store).
 *
 * Checked ids are kept as a plain array so store state stays serializable;
 * order is insertion order and carries no meaning.
 */

/** Check `id` if unchecked, uncheck it if checked. */
export function toggleChecked(
  checked: readonly string[],
  id: string
): string[] {
  return checked.includes(id)
    ? checked.filter((c) => c !== id)
    : [...checked, id]
}

/**
 * Shift-click: check every visible id between the anchor (the last plain
 * click/check) and the target, inclusive, adding to what's already checked.
 * With no usable anchor (none yet, or it's been filtered out of view) only the
 * target is checked. Returns `null` when the target isn't visible — nothing to
 * do.
 */
export function checkRange(
  checked: readonly string[],
  visibleIds: readonly string[],
  anchorId: string | null,
  targetId: string
): string[] | null {
  const targetIndex = visibleIds.indexOf(targetId)
  if (targetIndex === -1) return null
  const anchorIndex = anchorId ? visibleIds.indexOf(anchorId) : -1
  const start =
    anchorIndex === -1 ? targetIndex : Math.min(anchorIndex, targetIndex)
  const end =
    anchorIndex === -1 ? targetIndex : Math.max(anchorIndex, targetIndex)
  const next = new Set(checked)
  for (let i = start; i <= end; i++) next.add(visibleIds[i])
  return [...next]
}

/** "Select all": add every visible id to the checked set. */
export function checkAll(
  checked: readonly string[],
  visibleIds: readonly string[]
): string[] {
  return [...new Set([...checked, ...visibleIds])]
}
