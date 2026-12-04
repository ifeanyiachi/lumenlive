import { describe, expect, it } from "vitest"
import type { MediaAsset } from "@/types/media"
import { thumbnailJobFor, thumbnailJobs, tileImage } from "./thumbnails"

const asset = (over: Partial<MediaAsset>): MediaAsset => ({
  id: "a",
  name: "a",
  type: "image",
  filePath: "C:/m/a.jpg",
  fileSize: 1,
  tags: [],
  addedAt: 0,
  ...over,
})

const toSrc = (p: string) => `asset://${p}`

describe("thumbnailJobFor", () => {
  it("queues decodable images and every video", () => {
    expect(thumbnailJobFor(asset({}), new Set())).toEqual({
      assetId: "a",
      filePath: "C:/m/a.jpg",
      kind: "image",
    })
    expect(
      thumbnailJobFor(asset({ type: "video", filePath: "v.MOV" }), new Set())
    ).toMatchObject({ kind: "video" })
  })

  it("skips assets that already have a thumbnail, were attempted, or can't be thumbnailed", () => {
    const none = new Set<string>()
    expect(thumbnailJobFor(asset({ thumbnailPath: "t.jpg" }), none)).toBeNull()
    expect(
      thumbnailJobFor(asset({ thumbnailDataUrl: "data:x" }), none)
    ).toBeNull()
    expect(thumbnailJobFor(asset({}), new Set(["a"]))).toBeNull()
    expect(thumbnailJobFor(asset({ filePath: "" }), none)).toBeNull()
    expect(thumbnailJobFor(asset({ type: "audio" }), none)).toBeNull()
    expect(thumbnailJobFor(asset({ filePath: "logo.svg" }), none)).toBeNull()
    expect(thumbnailJobFor(asset({ filePath: "scan.bmp" }), none)).toBeNull()
  })

  it("thumbnailJobs keeps only the assets that need work", () => {
    const jobs = thumbnailJobs(
      [
        asset({ id: "1" }),
        asset({ id: "2", thumbnailPath: "t" }),
        asset({ id: "3", type: "video", filePath: "x.mp4" }),
      ],
      new Set()
    )
    expect(jobs.map((j) => j.assetId)).toEqual(["1", "3"])
  })
})

describe("tileImage", () => {
  it("prefers the cached thumbnail, then a data URL, then the original image", () => {
    expect(tileImage(asset({ thumbnailPath: "t.jpg" }), toSrc)).toEqual({
      src: "asset://t.jpg",
      cached: true,
    })
    expect(tileImage(asset({ thumbnailDataUrl: "data:img" }), toSrc)).toEqual({
      src: "data:img",
      cached: false,
    })
    expect(tileImage(asset({}), toSrc)).toEqual({
      src: "asset://C:/m/a.jpg",
      cached: false,
    })
  })

  it("never falls back to the video or audio file itself", () => {
    expect(tileImage(asset({ type: "video" }), toSrc)).toBeNull()
    expect(tileImage(asset({ type: "audio" }), toSrc)).toBeNull()
    expect(
      tileImage(asset({ type: "video", thumbnailPath: "f.jpg" }), toSrc)?.src
    ).toBe("asset://f.jpg")
  })
})
