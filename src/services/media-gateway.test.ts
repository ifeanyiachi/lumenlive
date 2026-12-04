import { beforeEach, describe, expect, it, vi } from "vitest"

const { invoke, listen, unlisten } = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  unlisten: vi.fn(),
}))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@tauri-apps/api/event", () => ({ listen }))

const gateway = await import("./media-gateway")

beforeEach(() => {
  invoke.mockReset()
  listen.mockReset()
  unlisten.mockReset()
})

describe("copyMediaToLibrary", () => {
  it("forwards per-file progress and removes the listener afterwards", async () => {
    let handler: ((e: { payload: unknown }) => void) | undefined
    listen.mockImplementation(async (_event, cb) => {
      handler = cb
      return unlisten
    })
    invoke.mockImplementation(async () => {
      handler?.({ payload: { current: 1, total: 2 } })
      handler?.({ payload: { current: 2, total: 2 } })
      return [{ path: "p" }]
    })
    const onProgress = vi.fn()
    const infos = await gateway.copyMediaToLibrary(["a", "b"], onProgress)
    expect(infos).toEqual([{ path: "p" }])
    expect(listen).toHaveBeenCalledWith(
      "media-import-progress",
      expect.any(Function)
    )
    expect(invoke).toHaveBeenCalledWith("copy_media_to_library", {
      paths: ["a", "b"],
    })
    expect(onProgress.mock.calls).toEqual([
      [1, 2],
      [2, 2],
    ])
    expect(unlisten).toHaveBeenCalledTimes(1)
  })

  it("removes the listener even when the copy fails", async () => {
    listen.mockResolvedValue(unlisten)
    invoke.mockRejectedValue(new Error("disk full"))
    await expect(gateway.copyMediaToLibrary(["a"], vi.fn())).rejects.toThrow(
      "disk full"
    )
    expect(unlisten).toHaveBeenCalledTimes(1)
  })

  it("doesn't listen at all without a progress callback", async () => {
    invoke.mockResolvedValue([])
    await gateway.copyMediaToLibrary(["a"])
    expect(listen).not.toHaveBeenCalled()
  })
})

describe("thumbnail commands", () => {
  it("generateImageThumbnail returns the cached path", async () => {
    invoke.mockResolvedValue("C:/cache/x.jpg")
    await expect(gateway.generateImageThumbnail("C:/a.png", 320)).resolves.toBe(
      "C:/cache/x.jpg"
    )
    expect(invoke).toHaveBeenCalledWith("generate_image_thumbnail", {
      path: "C:/a.png",
      maxSize: 320,
    })
  })

  it("storeMediaThumbnail strips the data-URL prefix", async () => {
    invoke.mockResolvedValue("C:/cache/v.jpg")
    await gateway.storeMediaThumbnail(
      "C:/v.mp4",
      320,
      "data:image/jpeg;base64,QUJD"
    )
    expect(invoke).toHaveBeenCalledWith("store_media_thumbnail", {
      path: "C:/v.mp4",
      maxSize: 320,
      dataBase64: "QUJD",
    })
  })
})
