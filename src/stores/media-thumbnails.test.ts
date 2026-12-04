import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { MediaAsset } from "@/types/media"

vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(async () => ({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))
vi.mock("@/lib/media-import", () => ({ isTauri: true }))
const { generateImageThumbnail, storeMediaThumbnail, videoThumbnail } =
  vi.hoisted(() => ({
    generateImageThumbnail: vi.fn(),
    storeMediaThumbnail: vi.fn(),
    videoThumbnail: vi.fn(),
  }))
vi.mock("@/services/media-gateway", () => ({
  generateImageThumbnail,
  storeMediaThumbnail,
}))
vi.mock("@/services/video-thumbnail", () => ({ videoThumbnail }))

const { useMediaStore } = await import("./media-store")
const { startMediaThumbnails, invalidateThumbnail } =
  await import("./media-thumbnails")

const asset = (id: string, over: Partial<MediaAsset> = {}): MediaAsset => ({
  id,
  name: id,
  type: "image",
  filePath: `C:/m/${id}.jpg`,
  fileSize: 0,
  tags: [],
  addedAt: 0,
  ...over,
})

/** Let queued jobs and their promise chains settle. */
const settle = async () => {
  for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0)
}

let stop: () => void

beforeEach(() => {
  vi.useFakeTimers()
  generateImageThumbnail.mockReset()
  storeMediaThumbnail.mockReset()
  videoThumbnail.mockReset()
  generateImageThumbnail.mockImplementation(
    async (path: string) => `${path}.thumb`
  )
  videoThumbnail.mockResolvedValue("data:image/jpeg;base64,AA")
  storeMediaThumbnail.mockImplementation(
    async (path: string) => `${path}.frame`
  )
})

afterEach(() => {
  stop?.()
  vi.useRealTimers()
})

describe("media thumbnailer", () => {
  it("thumbnails images and videos after the start delay, in one batched store write", async () => {
    useMediaStore.setState({
      assets: [
        asset("img1"),
        asset("vid1", { type: "video", filePath: "C:/m/vid1.mp4" }),
        asset("done", { thumbnailPath: "x" }),
      ],
    })
    const writes = vi.spyOn(useMediaStore.getState(), "setThumbnailPaths")
    stop = startMediaThumbnails()

    await vi.advanceTimersByTimeAsync(1_000)
    expect(generateImageThumbnail).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1_000)
    await settle()
    await vi.advanceTimersByTimeAsync(300)

    const byId = new Map(
      useMediaStore.getState().assets.map((a) => [a.id, a.thumbnailPath])
    )
    expect(byId.get("img1")).toBe("C:/m/img1.jpg.thumb")
    expect(byId.get("vid1")).toBe("C:/m/vid1.mp4.frame")
    expect(byId.get("done")).toBe("x")
    expect(generateImageThumbnail).toHaveBeenCalledTimes(1)
    expect(writes).toHaveBeenCalledTimes(1)
  })

  it("picks up newly added assets and attempts each asset once", async () => {
    useMediaStore.setState({ assets: [] })
    generateImageThumbnail.mockRejectedValue(new Error("corrupt"))
    stop = startMediaThumbnails()
    await vi.advanceTimersByTimeAsync(2_000)

    useMediaStore.getState().addAssets([asset("new1")])
    await settle()
    expect(generateImageThumbnail).toHaveBeenCalledTimes(1)

    // Unrelated library changes don't retry the failed asset.
    useMediaStore.getState().addAssets([asset("new2")])
    await settle()
    expect(generateImageThumbnail.mock.calls.map((c) => c[0])).toEqual([
      "C:/m/new1.jpg",
      "C:/m/new2.jpg",
    ])
  })

  it("invalidateThumbnail regenerates a stale thumbnail once", async () => {
    useMediaStore.setState({ assets: [asset("s1", { thumbnailPath: "gone" })] })
    stop = startMediaThumbnails()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(generateImageThumbnail).not.toHaveBeenCalled()

    invalidateThumbnail("s1")
    await settle()
    await vi.advanceTimersByTimeAsync(300)
    expect(generateImageThumbnail).toHaveBeenCalledTimes(1)
    expect(useMediaStore.getState().assets[0].thumbnailPath).toBe(
      "C:/m/s1.jpg.thumb"
    )

    invalidateThumbnail("s1")
    await settle()
    expect(generateImageThumbnail).toHaveBeenCalledTimes(1)
  })
})
