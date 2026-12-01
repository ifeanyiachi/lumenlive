import { describe, expect, it } from "vitest"

import type { DeviceRecord } from "@/types/collab"
import type { SharedFolderFile } from "@/types/collab-session"
import type { ScheduleOp } from "@/types/schedule-ops"

import {
  baseName,
  mayUpload,
  mediaTypeOfName,
  parseCatalog,
  parseThumbsRequest,
  parseThumbsResult,
  parseUploadRequest,
  resolveSharedOp,
  sharedMediaItem,
  thumbKey,
  thumbRequests,
  THUMBS_PER_REQUEST,
  toCatalog,
} from "./shared-folder"

const file: SharedFolderFile = {
  rel: "Videos/intro.mp4",
  path: "E:/Shared/Videos/intro.mp4",
  name: "intro.mp4",
  size: 10,
  mediaType: "video",
  modifiedMs: 1,
}

const lookup = (rel: string) => (rel === file.rel ? file : undefined)

describe("catalog", () => {
  it("publishes names, types and sizes, never paths, sorted", () => {
    const other = {
      ...file,
      rel: "a.png",
      name: "a.png",
      mediaType: "image" as const,
    }
    const catalog = toCatalog("E:\\\\Church\\\\Shared", [file, other])
    expect(catalog.folderName).toBe("Shared")
    expect(catalog.files.map((f) => f.rel)).toEqual([
      "a.png",
      "Videos/intro.mp4",
    ])
    expect(catalog.files[0]).not.toHaveProperty("path")
  })

  it("drops malformed entries from the network", () => {
    const parsed = parseCatalog({
      folderName: "Shared",
      files: [
        file,
        { ...file, rel: "" },
        { ...file, mediaType: "exe" },
        { ...file, size: -1 },
        "x",
      ],
    })
    expect(parsed.files).toHaveLength(1)
    expect(parseCatalog(null)).toEqual({ folderName: "", files: [] })
  })
})

describe("uploads", () => {
  const offer = {
    clientId: "c",
    uploadId: "0123456789abcdef",
    name: " welcome.png ",
    size: 300,
    mediaType: "image",
  }

  it("accepts a well-formed offer", () => {
    expect(parseUploadRequest(offer)).toEqual({ ...offer, name: "welcome.png" })
  })

  it.each([
    { ...offer, uploadId: "short" },
    { ...offer, uploadId: "../../x/../../yyyyy" },
    { ...offer, name: "" },
    { ...offer, name: "x".repeat(256) },
    { ...offer, size: 1.5 },
    { ...offer, mediaType: "exe" },
    { ...offer, clientId: "" },
  ])("refuses %j", (raw) => {
    expect(parseUploadRequest(raw)).toBeNull()
  })

  it("lets anyone but viewers and blocked devices send", () => {
    const device = (role: DeviceRecord["role"], blocked = false) =>
      ({ role, blocked }) as DeviceRecord
    expect(mayUpload(device("editor"))).toBe(true)
    expect(mayUpload(device("operator"))).toBe(true)
    expect(mayUpload(device("viewer"))).toBe(false)
    expect(mayUpload(device("cohost", true))).toBe(false)
    expect(mayUpload(undefined)).toBe(false)
  })

  it("knows media types and base names", () => {
    expect(mediaTypeOfName("Intro.MOV")).toBe("video")
    expect(mediaTypeOfName("notes.txt")).toBeNull()
    expect(baseName("D:\\\\ada\\\\slides\\\\welcome.png")).toBe("welcome.png")
    expect(baseName("/home/ada/welcome.png")).toBe("welcome.png")
  })
})

describe("shared-folder items", () => {
  const item = sharedMediaItem(file, { id: "i", mediaAssetId: "a" })

  it("makes a media item that names the shared file", () => {
    expect(item).toMatchObject({
      type: "media",
      label: "intro",
      sharedFile: "Videos/intro.mp4",
      cachedMediaType: "video",
    })
    expect(item.cachedFilePath).toBeUndefined()
  })

  it("points the item at the host's own copy", () => {
    const op: ScheduleOp = { type: "appendItem", scheduleId: "s", item, at: 0 }
    expect(resolveSharedOp(op, lookup)).toMatchObject({
      item: { cachedFilePath: "E:/Shared/Videos/intro.mp4" },
    })
    expect(
      resolveSharedOp(
        {
          type: "updateItem",
          scheduleId: "s",
          itemId: "i",
          patch: { sharedFile: file.rel } as never,
          at: 0,
        },
        lookup
      )
    ).toMatchObject({ patch: { cachedFilePath: file.path } })
  })

  it("refuses files that aren't in the folder, and leaves other ops alone", () => {
    expect(
      resolveSharedOp(
        {
          type: "appendItem",
          scheduleId: "s",
          item: { ...item, sharedFile: "../secret.mp4" },
          at: 0,
        },
        lookup
      )
    ).toBeNull()
    const plain: ScheduleOp = {
      type: "removeItems",
      scheduleId: "s",
      itemIds: ["x"],
      at: 0,
    }
    expect(resolveSharedOp(plain, lookup)).toBe(plain)
  })
})

describe("previews", () => {
  it("caps and dedupes what a collaborator asks for", () => {
    const rels = Array.from({ length: 30 }, (_, i) => `f${i % 20}.png`)
    expect(parseThumbsRequest({ rels })).toHaveLength(THUMBS_PER_REQUEST)
    expect(parseThumbsRequest({ rels: ["a", "a", 3, ""] })).toEqual(["a"])
    expect(parseThumbsRequest({ rels: "a" })).toBeNull()
  })

  it("keeps only image data URLs from the host", () => {
    expect(
      parseThumbsResult({
        type: "thumbs",
        thumbs: [
          { rel: "a", modifiedMs: 1, dataUrl: "data:image/jpeg;base64,xx" },
          { rel: "b", modifiedMs: 1, dataUrl: "javascript:alert(1)" },
          { rel: "c", modifiedMs: "1", dataUrl: null },
        ],
      })
    ).toEqual([
      { rel: "a", modifiedMs: 1, dataUrl: "data:image/jpeg;base64,xx" },
      { rel: "b", modifiedMs: 1, dataUrl: null },
    ])
  })

  it("asks only for previews it doesn't have, in batches", () => {
    const files = Array.from({ length: 15 }, (_, i) => ({
      ...file,
      rel: `f${i}.mp4`,
    }))
    const have = new Set([thumbKey("f0.mp4", 1), thumbKey("f1.mp4", 1)])
    const batches = thumbRequests(files, (k) => have.has(k))
    expect(batches.map((b) => b.length)).toEqual([12, 1])
    expect(batches[0]![0]).toBe("f2.mp4")
    // A changed file is a new key.
    expect(thumbKey("f0.mp4", 2)).not.toBe(thumbKey("f0.mp4", 1))
  })
})
