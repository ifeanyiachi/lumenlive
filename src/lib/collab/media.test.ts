import { describe, expect, it } from "vitest"

import type { MediaScheduleItem, ServiceSchedule } from "@/types/schedule"
import type { Presentation } from "@/types/slide"

import {
  mediaExt,
  mediaItemsInOp,
  fileKeyWire,
  mediaSyncLimitBytes,
  parseFileKey,
  resourceFilePaths,
  rewriteResourceFiles,
  servableFile,
  sharedFiles,
  statusKey,
  syncBlock,
  syncPercent,
} from "./media"

const media = (
  id: string,
  assetId: string,
  path?: string
): MediaScheduleItem => ({
  id,
  type: "media",
  label: id,
  order: 0,
  mediaAssetId: assetId,
  cachedFilePath: path,
  cachedMediaType: "video",
})

const shared: ServiceSchedule = {
  id: "s",
  name: "Sunday",
  createdAt: 0,
  updatedAt: 0,
  items: [
    media("m1", "asset-1", "C:/media/intro.mp4"),
    { id: "h", type: "header", label: "x", order: 1 },
  ],
}

describe("mediaItemsInOp", () => {
  it("finds media added or re-pointed by an op", () => {
    expect(
      mediaItemsInOp(
        { type: "appendItem", scheduleId: "s", item: media("n", "a2"), at: 0 },
        [shared]
      ).map((i) => i.mediaAssetId)
    ).toEqual(["a2"])
    expect(
      mediaItemsInOp(
        {
          type: "updateItem",
          scheduleId: "s",
          itemId: "m1",
          patch: { mediaAssetId: "asset-1" } as Partial<MediaScheduleItem>,
          at: 0,
        },
        [shared]
      )
    ).toHaveLength(1)
    // A label change doesn't need any file.
    expect(
      mediaItemsInOp(
        {
          type: "updateItem",
          scheduleId: "s",
          itemId: "m1",
          patch: { label: "x" },
          at: 0,
        },
        [shared]
      )
    ).toEqual([])
  })
})

const url = (path: string) =>
  `http://asset.localhost/${encodeURIComponent(path)}`

const deck = {
  id: "deck",
  name: "Announcements",
  createdAt: 0,
  updatedAt: 0,
  slides: [
    {
      id: "s1",
      background: { type: "image", imageUrl: url("D:/ada/bg.jpg") },
      elements: [
        { id: "e1", type: "image", imageUrl: url("D:/ada/logo.png") },
        { id: "e2", type: "image", imageUrl: "data:image/png;base64,AAAA" },
      ],
    },
  ],
} as unknown as Presentation

const resources = { songs: [], presentations: [deck], themes: [] }

describe("file keys", () => {
  it("round-trips asset and path keys and rejects anything else", () => {
    for (const key of [
      { kind: "asset" as const, mediaAssetId: "asset-1" },
      { kind: "path" as const, path: "D:/ada/logo.png" },
    ]) {
      expect(parseFileKey(fileKeyWire(key))).toEqual(key)
    }
    expect(statusKey({ kind: "path", path: "x" })).toBe("path:x")
    for (const bad of [
      null,
      "asset-1",
      {},
      { mediaAssetId: "" },
      { mediaAssetId: 3 },
      { path: "" },
      { path: "x".repeat(5000) },
    ]) {
      expect(parseFileKey(bad)).toBeNull()
    }
  })

  it("keeps a sensible extension", () => {
    expect(mediaExt("Intro.MP4", "video")).toBe("mp4")
    expect(mediaExt("no-extension", "image")).toBe("png")
    expect(mediaExt("weird.???", "audio")).toBe("mp3")
  })
})

describe("what may be served", () => {
  const library = (id: string) =>
    id === "asset-1"
      ? "D:/library/intro.mp4"
      : id === "other"
        ? "D:/secret.mp4"
        : undefined
  const files = sharedFiles(shared, resources)

  it("finds the files baked into the shared slides, not data URLs", () => {
    expect(resourceFilePaths(resources).sort()).toEqual([
      "D:/ada/bg.jpg",
      "D:/ada/logo.png",
    ])
    expect([...files.assetIds]).toEqual(["asset-1"])
  })

  it("serves only the shared schedule's media and slide files", () => {
    const asset = (mediaAssetId: string) => ({
      kind: "asset" as const,
      mediaAssetId,
    })
    expect(servableFile(asset("asset-1"), shared, files, library)).toBe(
      "D:/library/intro.mp4"
    )
    expect(servableFile(asset("asset-1"), shared, files, () => undefined)).toBe(
      "C:/media/intro.mp4"
    )
    expect(servableFile(asset("other"), shared, files, library)).toBeNull()
    expect(
      servableFile(
        { kind: "path", path: "D:/ada/logo.png" },
        shared,
        files,
        library
      )
    ).toBe("D:/ada/logo.png")
    expect(
      servableFile(
        { kind: "path", path: "C:/Windows/win.ini" },
        shared,
        files,
        library
      )
    ).toBeNull()
  })

  it("re-points slides at received files, leaving the rest", () => {
    const out = rewriteResourceFiles(
      resources,
      new Map([["D:/ada/logo.png", "C:/app/collab/media/ab.png"]]),
      (p) => `local:${p}`
    )
    const slide = out.presentations[0]!.slides[0]!
    const [logo, data] = slide.elements as { imageUrl: string }[]
    expect(logo!.imageUrl).toBe("local:C:/app/collab/media/ab.png")
    expect(data!.imageUrl).toBe("data:image/png;base64,AAAA")
    expect(slide.background.imageUrl).toBe(url("D:/ada/bg.jpg"))
  })
})

describe("sync status", () => {
  it("blocks going live until the file is ready", () => {
    expect(syncBlock(undefined)).toBeNull()
    expect(syncBlock({ state: "ready", received: 10, size: 10 })).toBeNull()
    expect(
      syncBlock({ state: "syncing", received: 4, size: 10 })
    ).toMatchObject({
      state: "syncing",
    })
  })

  it("reports whole percentages and limits", () => {
    expect(syncPercent({ state: "syncing", received: 1, size: 3 })).toBe(33)
    expect(syncPercent({ state: "waiting", received: 0, size: 0 })).toBe(0)
    expect(mediaSyncLimitBytes(1)).toBe(1024 * 1024)
    expect(mediaSyncLimitBytes(0)).toBe(Number.POSITIVE_INFINITY)
  })
})
