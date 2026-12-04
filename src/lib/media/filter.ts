import type { Collection, MediaAsset, MediaType } from "@/types/media"
import { sortByRecency } from "./ordering"

export interface LibraryFilter {
  filter: MediaType | "all"
  searchQuery: string
  activeCollectionId: string | null
  collections: readonly Collection[]
}

/**
 * The media library as the grid shows it: narrowed by type, by a
 * case-insensitive search over name and tags, and by the active collection (an
 * unknown collection id filters nothing), then most-recently-added first.
 *
 * The single definition shared by the library grid and the store's
 * `filteredAssets()`, which had drifted into two hand-kept copies. Pure.
 */
export function filterLibrary(
  assets: readonly MediaAsset[],
  { filter, searchQuery, activeCollectionId, collections }: LibraryFilter
): MediaAsset[] {
  let filtered = assets as MediaAsset[]
  if (filter !== "all") {
    filtered = filtered.filter((a) => a.type === filter)
  }
  if (searchQuery.trim()) {
    const q = searchQuery.toLowerCase()
    filtered = filtered.filter(
      (a) =>
        a.name.toLowerCase().includes(q) ||
        a.tags.some((t) => t.toLowerCase().includes(q))
    )
  }
  if (activeCollectionId) {
    const collection = collections.find((c) => c.id === activeCollectionId)
    if (collection) {
      const idSet = new Set(collection.assetIds)
      filtered = filtered.filter((a) => idSet.has(a.id))
    }
  }
  return sortByRecency(filtered)
}
