import { describe, expect, it } from "vitest"
import type { MediaAsset } from "@/types/media"
import { dragSelection } from "./drag-selection"

const assets = ["a", "b", "c", "d"].map(
  (id) => ({ id }) as unknown as MediaAsset
)

describe("dragSelection", () => {
  it("drags the whole checked set, in library order, from a checked tile", () => {
    const ids = dragSelection(assets, new Set(["d", "b"]), "d").map((a) => a.id)
    expect(ids).toEqual(["b", "d"])
  })

  it("drags only the tile itself when it isn't part of a multi-selection", () => {
    expect(dragSelection(assets, new Set(["b", "d"]), "a")).toEqual([assets[0]])
    expect(dragSelection(assets, new Set(["c"]), "c")).toEqual([assets[2]])
    expect(dragSelection(assets, new Set(), "z")).toEqual([])
  })
})
