// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { SlideBackground, SlideElement } from "@/types/slide"
import {
  createVideoUsage,
  ensureVideo,
  hiddenVideoOwners,
  pauseVideosExcept,
  releaseVideo,
  releaseVideoCache,
  releaseUnusedVideos,
  slideVideoSources,
  syncVideoPlayback,
} from "./videos"

const videoEl = (
  url: string,
  over: Partial<{ muted: boolean; loop: boolean; visible: boolean }> = {}
) =>
  ({
    id: url,
    type: "video",
    videoUrl: url,
    muted: false,
    loop: false,
    ...over,
  }) as unknown as SlideElement
const content = (
  background: SlideBackground,
  elements: SlideElement[] = []
) => ({ background, elements })

describe("slideVideoSources", () => {
  it("lists the background (muted, looping) then each video element", () => {
    expect(
      slideVideoSources(
        content({ type: "video", videoUrl: "bg.mp4" }, [
          videoEl("a.mp4", { muted: true, loop: true }),
          videoEl("b.mp4"),
        ])
      )
    ).toEqual([
      { url: "bg.mp4", muted: true, loop: true },
      { url: "a.mp4", muted: true, loop: true },
      { url: "b.mp4", muted: false, loop: false },
    ])
  })

  it("skips hidden or url-less elements and non-video backgrounds", () => {
    expect(
      slideVideoSources(
        content({ type: "solid", color: "#000" }, [
          videoEl("hidden.mp4", { visible: false }),
          videoEl(""),
        ])
      )
    ).toEqual([])
  })

  it("dedupes across contents, a background beating an element", () => {
    const sources = slideVideoSources(
      content({ type: "transparent" }, [videoEl("x.mp4")]),
      content({ type: "video", videoUrl: "x.mp4" })
    )
    expect(sources).toEqual([{ url: "x.mp4", muted: true, loop: true }])
  })
})

describe("createVideoUsage", () => {
  it("unions every owner and reports an owner's previous urls", () => {
    const usage = createVideoUsage()
    expect([...usage.set("slide", ["a", "b"])]).toEqual([])
    usage.set("base", ["c"])
    expect(usage.inUse()).toEqual(new Set(["a", "b", "c"]))
    expect([...usage.set("slide", ["b"])]).toEqual(["a", "b"])
    expect(usage.inUse()).toEqual(new Set(["b", "c"]))
  })
})

interface FakeVideo {
  crossOrigin: string
  muted: boolean
  loop: boolean
  playsInline: boolean
  src: string
  readyState: number
  currentTime: number
  onloadeddata: (() => void) | null
  onerror: (() => void) | null
  play: ReturnType<typeof vi.fn>
  pause: ReturnType<typeof vi.fn>
  load: ReturnType<typeof vi.fn>
  addEventListener: ReturnType<typeof vi.fn>
}
const fakeVideo = (over: Partial<FakeVideo> = {}): FakeVideo => ({
  crossOrigin: "",
  muted: false,
  loop: false,
  playsInline: false,
  src: "",
  readyState: 0,
  currentTime: 5,
  onloadeddata: null,
  onerror: null,
  play: vi.fn(() => Promise.resolve()),
  pause: vi.fn(),
  load: vi.fn(),
  addEventListener: vi.fn(),
  ...over,
})

describe("ensureVideo", () => {
  let created: FakeVideo[]
  beforeEach(() => {
    created = []
    vi.spyOn(document, "createElement").mockImplementation((() => {
      const v = fakeVideo()
      created.push(v)
      return v
    }) as unknown as typeof document.createElement)
    vi.spyOn(console, "warn").mockImplementation(() => {})
  })
  afterEach(() => vi.restoreAllMocks())

  const asCache = (entries: [string, FakeVideo][] = []) =>
    new Map(entries) as unknown as Map<string, HTMLVideoElement>

  it("creates and caches a new video at once, playing it when data lands", () => {
    const cache = asCache()
    const onReady = vi.fn()
    ensureVideo(
      cache,
      { url: "a.mp4", muted: false, loop: true },
      { crossOrigin: true, onReady }
    )
    const [v] = created
    expect(cache.get("a.mp4")).toBe(v)
    expect(v).toMatchObject({
      src: "a.mp4",
      crossOrigin: "anonymous",
      muted: false,
      loop: true,
    })
    expect(v.load).toHaveBeenCalled()
    expect(v.play).not.toHaveBeenCalled()
    v.onloadeddata!()
    expect(v.play).toHaveBeenCalled()
    expect(onReady).toHaveBeenCalledTimes(1)
  })

  it("forceMute overrides an audible source", () => {
    ensureVideo(
      asCache(),
      { url: "a.mp4", muted: false, loop: false },
      { forceMute: true }
    )
    expect(created[0].muted).toBe(true)
  })

  it("reports a load failure", () => {
    const onError = vi.fn()
    ensureVideo(
      asCache(),
      { url: "bad.mp4", muted: true, loop: true },
      {
        onError,
      }
    )
    created[0].onerror!()
    expect(onError).toHaveBeenCalled()
  })

  it("resumes a cached video, restarting only when asked", () => {
    const v = fakeVideo({ readyState: 4 })
    const cache = asCache([["a.mp4", v]])
    const onReady = vi.fn()
    ensureVideo(cache, { url: "a.mp4", muted: true, loop: true }, { onReady })
    expect(v.currentTime).toBe(5) // continued
    expect(v.play).toHaveBeenCalled()
    expect(onReady).toHaveBeenCalledTimes(1) // already paintable → immediate
    ensureVideo(
      cache,
      { url: "a.mp4", muted: true, loop: true },
      {
        restart: true,
      }
    )
    expect(v.currentTime).toBe(0)
    expect(created).toHaveLength(0)
  })

  it("waits for data before reporting a cached-but-unbuffered video ready", () => {
    const v = fakeVideo({ readyState: 1 })
    const onReady = vi.fn()
    ensureVideo(
      asCache([["a.mp4", v]]),
      { url: "a.mp4", muted: true, loop: true },
      {
        onReady,
      }
    )
    expect(onReady).not.toHaveBeenCalled()
    expect(v.addEventListener).toHaveBeenCalledWith(
      "loadeddata",
      expect.any(Function),
      { once: true }
    )
  })

  it("falls back to muted playback when audible autoplay is refused", async () => {
    const v = fakeVideo({ readyState: 4 })
    v.play
      .mockImplementationOnce(() => Promise.reject(new Error("autoplay")))
      .mockImplementation(() => Promise.resolve())
    ensureVideo(asCache([["a.mp4", v]]), {
      url: "a.mp4",
      muted: false,
      loop: true,
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(v.muted).toBe(true)
    expect(v.play).toHaveBeenCalledTimes(2)
  })
})

describe("releaseUnusedVideos", () => {
  const releasable = () =>
    Object.assign(fakeVideo(), { removeAttribute: vi.fn() })

  it("releases the oldest unused videos beyond the spare count, never one in use", () => {
    const v = {
      old: releasable(),
      live: releasable(),
      mid: releasable(),
      recent: releasable(),
    }
    const cache = new Map(Object.entries(v)) as unknown as Map<
      string,
      HTMLVideoElement
    >
    releaseUnusedVideos(cache, new Set(["live"]), 1)
    expect([...cache.keys()]).toEqual(["live", "recent"])
    expect(v.old.removeAttribute).toHaveBeenCalledWith("src")
    expect(v.mid.removeAttribute).toHaveBeenCalledWith("src")
    expect(v.live.removeAttribute).not.toHaveBeenCalled()
    expect(v.recent.removeAttribute).not.toHaveBeenCalled()
  })

  it("keeps everything while the unused count is within the spare", () => {
    const cache = new Map([["a", releasable()]]) as unknown as Map<
      string,
      HTMLVideoElement
    >
    releaseUnusedVideos(cache, new Set(), 4)
    expect(cache.size).toBe(1)
  })
})

describe("pauseVideosExcept", () => {
  it("pauses only videos outside the keep set", () => {
    const keep = fakeVideo()
    const drop = fakeVideo()
    const cache = new Map([
      ["keep.mp4", keep],
      ["drop.mp4", drop],
    ]) as unknown as Map<string, HTMLVideoElement>
    pauseVideosExcept(cache, new Set(["keep.mp4"]))
    expect(keep.pause).not.toHaveBeenCalled()
    expect(drop.pause).toHaveBeenCalled()
  })
})

describe("releaseVideo / releaseVideoCache", () => {
  const releasable = () =>
    Object.assign(fakeVideo({ onloadeddata: () => {}, onerror: () => {} }), {
      removeAttribute: vi.fn(),
    })

  it("pauses, detaches the source, reloads, and drops handlers", () => {
    const v = releasable()
    releaseVideo(v as unknown as HTMLVideoElement)
    expect(v.pause).toHaveBeenCalled()
    expect(v.removeAttribute).toHaveBeenCalledWith("src")
    expect(v.load).toHaveBeenCalled()
    expect(v.onloadeddata).toBeNull()
    expect(v.onerror).toBeNull()
  })

  it("releases every cached video and empties the cache", () => {
    const a = releasable()
    const b = releasable()
    const cache = new Map([
      ["a.mp4", a],
      ["b.mp4", b],
    ]) as unknown as Map<string, HTMLVideoElement>
    releaseVideoCache(cache)
    expect(a.removeAttribute).toHaveBeenCalledWith("src")
    expect(b.removeAttribute).toHaveBeenCalledWith("src")
    expect(cache.size).toBe(0)
  })
})

describe("hiddenVideoOwners", () => {
  const v = {
    blackout: false,
    logo: false,
    clear: false,
    baseBehindContent: false,
  }
  it("Black and Logo hide everything", () => {
    expect(hiddenVideoOwners({ ...v, blackout: true })).toEqual([
      "slide",
      "base",
      "overlays",
    ])
    expect(hiddenVideoOwners({ ...v, logo: true, clear: true })).toEqual([
      "slide",
      "base",
      "overlays",
    ])
  })
  it("Clear hides only the slide", () => {
    expect(hiddenVideoOwners({ ...v, clear: true })).toEqual(["slide"])
  })
  it("the backdrop shows only behind transparent content", () => {
    expect(hiddenVideoOwners(v)).toEqual(["base"])
    expect(hiddenVideoOwners({ ...v, baseBehindContent: true })).toEqual([])
  })
})

describe("syncVideoPlayback", () => {
  const video = (paused: boolean) => ({
    paused,
    currentTime: 9,
    play: vi.fn(() => Promise.resolve()),
    pause: vi.fn(),
  })

  it("pauses hidden or unused videos and resumes visible paused ones in place", () => {
    const shown = video(true)
    const hiddenOwner = video(false)
    const unused = video(false)
    const cache = new Map([
      ["shown.mp4", shown],
      ["hidden.mp4", hiddenOwner],
      ["unused.mp4", unused],
    ]) as unknown as Map<string, HTMLVideoElement>
    const usage = createVideoUsage()
    usage.set("slide", ["shown.mp4"])
    usage.set("base", ["hidden.mp4"])
    usage.setHidden(["base"])
    syncVideoPlayback(cache, usage)
    expect(shown.play).toHaveBeenCalled()
    expect(shown.currentTime).toBe(9)
    expect(hiddenOwner.pause).toHaveBeenCalled()
    expect(unused.pause).toHaveBeenCalled()
  })

  it("a url shared with a visible owner keeps playing", () => {
    const usage = createVideoUsage()
    usage.set("slide", ["x.mp4"])
    usage.set("base", ["x.mp4"])
    usage.setHidden(["base"])
    expect(usage.isPlaying("x.mp4")).toBe(true)
    usage.setHidden(["base", "slide"])
    expect(usage.isPlaying("x.mp4")).toBe(false)
  })
})

describe("ensureVideo shouldPlay", () => {
  afterEach(() => vi.restoreAllMocks())
  it("loads but does not play while held", () => {
    const v = fakeVideo({ readyState: 4 })
    const cache = new Map([["a.mp4", v]]) as unknown as Map<
      string,
      HTMLVideoElement
    >
    const onReady = vi.fn()
    ensureVideo(
      cache,
      { url: "a.mp4", muted: true, loop: true },
      {
        shouldPlay: () => false,
        onReady,
      }
    )
    expect(v.play).not.toHaveBeenCalled()
    expect(onReady).toHaveBeenCalled()
  })
})
