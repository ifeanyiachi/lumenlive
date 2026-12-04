import { describe, expect, it } from "vitest"
import type { MediaAsset } from "@/types/media"
import { filterLibrary } from "./filter"

const asset = (id: string, over: Partial<MediaAsset> = {}): MediaAsset => ({
  id,
  name: id,
  type: "image",
  filePath: `${id}.jpg`,
  fileSize: 0,
  tags: [],
  addedAt: 0,
  ...over,
})

const library = [
  asset("sunset", { addedAt: 1, tags: ["Outdoor"] }),
  asset("intro", { type: "video", addedAt: 3 }),
  asset("hymn", { type: "audio", addedAt: 2 }),
  asset("Cross", { addedAt: 4 }),
]
const none = {
  filter: "all" as const,
  searchQuery: "",
  activeCollectionId: null,
  collections: [],
}
const ids = (list: MediaAsset[]) => list.map((a) => a.id)

describe("filterLibrary", () => {
  it("returns everything most-recent first by default", () => {
    expect(ids(filterLibrary(library, none))).toEqual([
      "Cross",
      "intro",
      "hymn",
      "sunset",
    ])
  })

  it("filters by type and case-insensitive name/tag search", () => {
    expect(ids(filterLibrary(library, { ...none, filter: "video" }))).toEqual([
      "intro",
    ])
    expect(
      ids(filterLibrary(library, { ...none, searchQuery: "cro" }))
    ).toEqual(["Cross"])
    expect(
      ids(filterLibrary(library, { ...none, searchQuery: "outdoor" }))
    ).toEqual(["sunset"])
    expect(
      ids(filterLibrary(library, { ...none, searchQuery: "  " }))
    ).toHaveLength(4)
  })

  it("narrows to the active collection; an unknown collection filters nothing", () => {
    const collections = [
      { id: "c1", name: "C", assetIds: ["hymn", "sunset"], createdAt: 0 },
    ]
    expect(
      ids(
        filterLibrary(library, {
          ...none,
          activeCollectionId: "c1",
          collections,
        })
      )
    ).toEqual(["hymn", "sunset"])
    expect(
      filterLibrary(library, {
        ...none,
        activeCollectionId: "gone",
        collections,
      })
    ).toHaveLength(4)
  })

  it("does not mutate its input", () => {
    const copy = [...library]
    filterLibrary(library, none)
    expect(library).toEqual(copy)
  })
})
