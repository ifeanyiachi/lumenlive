// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { createVideoUsage } from "@/lib/slide-renderer/videos"
import { registerSlideListener } from "./slide-listener"
import { BROADCAST_EVENTS } from "@/services/broadcast-content-gateway"
import type { OutputRuntime } from "../runtime"
import type { RenderLoop } from "@/lib/broadcast-output/render-loop"
import type { Slide } from "@/types/slide"

/**
 * Video lifecycle on the slide path. Scripture reaches the output as a
 * `slide-update` too (`presentScripture` in `stores/broadcast/sync`), so these
 * pin that moving off a video slide — to scripture or any other slide — stops
 * the videos it no longer shows, while a video carried onto the next slide (a
 * song's background across lyric slides) keeps playing without restarting.
 */

const { handlers } = vi.hoisted(() => ({
  handlers: new Map<string, (e: { payload: unknown }) => void>(),
}))
vi.mock("@/services/broadcast-content-gateway", async (orig) => {
  const actual =
    await orig<typeof import("@/services/broadcast-content-gateway")>()
  return {
    ...actual,
    listenOutputEvent: (
      event: string,
      handler: (e: { payload: unknown }) => void
    ) => {
      handlers.set(event, handler)
      return Promise.resolve(() => {})
    },
  }
})

interface FakeVideo {
  paused?: boolean
  src: string
  muted: boolean
  loop: boolean
  readyState: number
  currentTime: number
  onloadeddata: (() => void) | null
  onerror: (() => void) | null
  play: ReturnType<typeof vi.fn>
  pause: ReturnType<typeof vi.fn>
  load: ReturnType<typeof vi.fn>
  addEventListener: ReturnType<typeof vi.fn>
}
function makeVideo(): FakeVideo {
  return {
    src: "",
    muted: false,
    loop: false,
    readyState: 0,
    currentTime: 7,
    onloadeddata: null,
    onerror: null,
    play: vi.fn(() => Promise.resolve()),
    pause: vi.fn(),
    load: vi.fn(),
    addEventListener: vi.fn(),
  }
}

function makeRuntime() {
  return {
    activeMode: { current: "slide" as "slide" | "media" },
    latestSlide: { current: null as unknown },
    latestMedia: { current: null },
    layerFilterRef: { current: null },
    videoRef: { current: null },
    audioRef: { current: null },
    videoRafRef: { current: 0 },
    slideAnimTracker: { current: null },
    imageCacheRef: { current: new Map<string, HTMLImageElement>() },
    videoCacheRef: { current: new Map<string, HTMLVideoElement>() },
    videoUsageRef: { current: createVideoUsage() },
    blackoutRef: { current: false },
    showLogoRef: { current: false },
    clearForegroundRef: { current: false },
    mediaLayerRef: { current: null },
    mediaLayerVideoRef: { current: null },
    computeSurface: () => ({ width: 1920, height: 1080 }),
    snapshotCurrentCanvas: vi.fn(),
    snapshotElementsOnly: vi.fn(),
    startTransition: vi.fn(),
    startSlideVideoLoop: vi.fn(),
    startMediaLayerVideoLoop: vi.fn(),
    draw: vi.fn(),
    pushNdiBurst: vi.fn(),
    logDebug: vi.fn(),
  }
}

const slide = (
  name: string,
  background: Slide["background"],
  elements: Slide["elements"] = []
) => ({ id: name, name, background, elements }) as unknown as Slide
const videoSlide = (name: string, bg = "bg.mp4") =>
  slide(name, { type: "video", videoUrl: bg }, [
    {
      id: "clip",
      type: "video",
      videoUrl: "clip.mp4",
      muted: true,
      loop: true,
    } as Slide["elements"][number],
  ])
// What `presentScripture` produces with an ordinary (non-video) scripture theme.
const scriptureSlide = () =>
  slide("live-scripture", { type: "solid", color: "#000" })

let rt: ReturnType<typeof makeRuntime>
const push = (s: Slide) =>
  handlers.get(BROADCAST_EVENTS.slideUpdate)!({ payload: { slide: s } })
const video = (url: string) =>
  rt.videoCacheRef.current.get(url) as unknown as FakeVideo

beforeEach(() => {
  vi.useFakeTimers()
  handlers.clear()
  vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
    if (tag === "video") return makeVideo() as unknown as HTMLElement
    return document.createElementNS("http://www.w3.org/1999/xhtml", tag)
  }) as typeof document.createElement)
  vi.stubGlobal("cancelAnimationFrame", vi.fn())
  rt = makeRuntime()
  registerSlideListener(
    rt as unknown as OutputRuntime,
    { activate: vi.fn(), deactivate: vi.fn() } as unknown as RenderLoop
  )
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe("slide-path video lifecycle", () => {
  it("loads the background and element videos and runs the video loop", () => {
    push(videoSlide("a"))
    expect(video("bg.mp4")).toBeDefined()
    expect(video("clip.mp4")).toBeDefined()
    video("bg.mp4").readyState = 2
    video("bg.mp4").onloadeddata!()
    expect(rt.startSlideVideoLoop).toHaveBeenCalled()
  })

  it("pauses every video of the previous slide when scripture goes live", () => {
    push(videoSlide("a"))
    push(scriptureSlide())
    expect(video("bg.mp4").pause).toHaveBeenCalled()
    expect(video("clip.mp4").pause).toHaveBeenCalled()
  })

  it("keeps a video the next slide also uses playing, without restarting it", () => {
    push(videoSlide("lyric-1"))
    const bg = video("bg.mp4")
    bg.readyState = 4
    bg.currentTime = 12
    push(videoSlide("lyric-2"))
    expect(bg.pause).not.toHaveBeenCalled()
    expect(bg.currentTime).toBe(12)
  })

  it("holds the base backdrop's video behind opaque slides, plays it behind transparent ones", () => {
    rt.videoUsageRef.current.set("base", ["base.mp4"])
    const base = makeVideo()
    rt.videoCacheRef.current.set(
      "base.mp4",
      base as unknown as HTMLVideoElement
    )
    push(scriptureSlide()) // opaque: the backdrop is covered
    expect(base.pause).toHaveBeenCalled()

    const paused = { ...base, paused: true }
    rt.videoCacheRef.current.set(
      "base.mp4",
      paused as unknown as HTMLVideoElement
    )
    push(slide("lower-third", { type: "transparent" }))
    expect(paused.play).toHaveBeenCalled()
  })
})

describe("Black / Logo / Clear holds", () => {
  const hold = (h: Partial<Record<"blackout" | "logo" | "clear", boolean>>) => {
    rt.blackoutRef.current = !!h.blackout
    rt.showLogoRef.current = !!h.logo
    rt.clearForegroundRef.current = !!h.clear
  }

  it("a slide pushed during Black loads its videos but does not play them", () => {
    hold({ blackout: true })
    push(videoSlide("a"))
    const bg = video("bg.mp4")
    bg.readyState = 2
    bg.onloadeddata!()
    expect(bg.play).not.toHaveBeenCalled()
  })

  it("a slide pushed during Clear holds its videos (the slide is hidden)", () => {
    hold({ clear: true })
    push(videoSlide("a"))
    const clip = video("clip.mp4")
    clip.onloadeddata!()
    expect(clip.play).not.toHaveBeenCalled()
  })

  it("plays normally with no hold", () => {
    push(videoSlide("a"))
    const clip = video("clip.mp4")
    clip.onloadeddata!()
    expect(clip.play).toHaveBeenCalled()
  })
})
