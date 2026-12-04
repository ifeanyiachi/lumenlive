import type { MediaAsset } from "@/types/media"

/**
 * The assets a media-tile drag carries: the whole checked set (in library
 * order) when the dragged tile is part of a multi-selection, else just the
 * dragged asset.
 *
 * Tiles call this lazily when a drag *starts*, rather than every tile
 * precomputing it per render — the old per-tile `filter` was O(checked × n)
 * per render, i.e. O(n²) after Select All.
 */
export function dragSelection(
  assets: readonly MediaAsset[],
  checkedIds: ReadonlySet<string>,
  assetId: string
): MediaAsset[] {
  if (checkedIds.has(assetId) && checkedIds.size > 1) {
    return assets.filter((a) => checkedIds.has(a.id))
  }
  const asset = assets.find((a) => a.id === assetId)
  return asset ? [asset] : []
}
