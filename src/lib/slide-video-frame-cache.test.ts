// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { SlideBackground, SlideElement } from "@/types/slide"
import {
  ensureSlideVideoFrames,
  getSlideVideoFrameCache,
  resetSlideVideoFrameCache,
} from "./slide-video-frame-cache"

interface FakeVideo {
  muted: boolean
  src: string
  readyState: number
  onloadeddata: (() => void) | null
  onerror: (() => void) | null
  load: ReturnType<typeof vi.fn>
  removeAttribute: ReturnType<typeof vi.fn>
}
let created: FakeVideo[]

const withVideo = (url: string) => ({
  background: { type: "video", videoUrl: url } as SlideBackground,
  elements: [] as SlideElement[],
})

beforeEach(() => {
  created = []
  resetSlideVideoFrameCache()
  vi.spyOn(document, "createElement").mockImplementation((() => {
    const v: FakeVideo = {
      muted: false,
      src: "",
      readyState: 0,
      onloadeddata: null,
      onerror: null,
      load: vi.fn(),
      removeAttribute: vi.fn(),
    }
    created.push(v)
    return v
  }) as unknown as typeof document.createElement)
})
afterEach(() => vi.restoreAllMocks())

describe("ensureSlideVideoFrames", () => {
  it("decodes each url once (muted) and notifies every waiting thumbnail", () => {
    const a = vi.fn()
    const b = vi.fn()
    ensureSlideVideoFrames(withVideo("bg.mp4"), a)
    ensureSlideVideoFrames(withVideo("bg.mp4"), b)
    expect(created).toHaveLength(1)
    expect(created[0].muted).toBe(true)
    expect(getSlideVideoFrameCache().get("bg.mp4")).toBe(created[0])

    created[0].readyState = 2
    created[0].onloadeddata!()
    expect(a).toHaveBeenCalledTimes(1)
    expect(b).toHaveBeenCalledTimes(1)

    // Already decoded: no new decoder, no callback.
    const c = vi.fn()
    ensureSlideVideoFrames(withVideo("bg.mp4"), c)
    expect(created).toHaveLength(1)
    expect(c).not.toHaveBeenCalled()
  })

  it("caps the cache, releasing the oldest decoder", () => {
    for (let i = 0; i < 25; i++)
      ensureSlideVideoFrames(withVideo(`${i}.mp4`), vi.fn())
    const cache = getSlideVideoFrameCache()
    expect(cache.size).toBe(24)
    expect(cache.has("0.mp4")).toBe(false)
    expect(created[0].removeAttribute).toHaveBeenCalledWith("src")
  })
})
