// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import type { Slide } from "@/types/slide"
import {
  advanceLiveMotion,
  beginLiveMotion,
  buildAnimatedSlideInfo,
  createLiveMotion,
  liveMotionPending,
  liveMotionRenderOptions,
  paintLiveTransition,
  slideHasEntryAnimation,
} from "./live-motion"

// jsdom has no 2D context; a recording stand-in is enough for snapshot/measure.
// Every context logs into `ctxCalls` so a test can see what was painted.
let ctxCalls: string[] = []
function fakeCtx(): CanvasRenderingContext2D {
  return new Proxy(
    {},
    {
      get(_t, prop: string) {
        if (prop === "measureText")
          return (t: string) => ({ width: t.length * 10 })
        return (...args: unknown[]) => {
          void args
          ctxCalls.push(prop)
        }
      },
      set: () => true,
    }
  ) as unknown as CanvasRenderingContext2D
}

beforeEach(() => {
  ctxCalls = []
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () => fakeCtx() as never
  )
})
afterEach(() => vi.restoreAllMocks())

const text = (over: Record<string, unknown> = {}) => ({
  id: "t1",
  type: "text",
  x: 0,
  y: 0,
  width: 50,
  height: 20,
  text: "Amazing grace how sweet the sound",
  fontFamily: "Inter",
  fontSize: 60,
  fontWeight: 400,
  lineHeight: 1.2,
  horizontalAlign: "center",
  verticalAlign: "middle",
  ...over,
})

const slide = (over: Partial<Slide> = {}) =>
  ({
    background: { type: "solid", color: "#000" },
    elements: [],
    ...over,
  }) as unknown as Slide

const fade = { type: "fade", duration: 500, delay: 0, easing: "linear" }

const input = (previous: Slide | null) => ({
  canvas: document.createElement("canvas"),
  previous,
  width: 1920,
  height: 1080,
  caches: {},
  now: 1000,
})

describe("slideHasEntryAnimation", () => {
  it("detects entry animations and text builds, ignoring 'none'", () => {
    expect(slideHasEntryAnimation(slide())).toBe(false)
    expect(
      slideHasEntryAnimation(
        slide({
          elements: [
            text({ animation: { entry: { ...fade, type: "none" } } }),
          ] as never,
        })
      )
    ).toBe(false)
    expect(
      slideHasEntryAnimation(
        slide({ elements: [text({ animation: { entry: fade } })] as never })
      )
    ).toBe(true)
    expect(
      slideHasEntryAnimation(
        slide({
          elements: [
            text({ textBuild: { type: "line", duration: 300, delay: 0 } }),
          ] as never,
        })
      )
    ).toBe(true)
  })
})

describe("buildAnimatedSlideInfo", () => {
  it("carries animation inputs and counts only for text elements", () => {
    const s = slide({
      elements: [
        text({ animation: { entry: fade } }),
        { id: "i1", type: "image", imageUrl: "x.png" },
      ] as never,
    })
    const info = buildAnimatedSlideInfo(s, fakeCtx(), 1920, 1080)
    expect(info.elements.map((e) => e.id)).toEqual(["t1", "i1"])
    expect(info.elements[0].animation).toEqual({ entry: fade })
    expect(info.elements[0].textLineCount).toBeGreaterThan(0)
    expect(info.elements[0].textWordCount).toBe(6)
    expect(info.elements[1].textLineCount).toBeUndefined()
    expect(info.elements[1].textWordCount).toBeUndefined()
  })
})

describe("live motion", () => {
  it("runs a transition only from a previous slide, then ends it", () => {
    const next = slide({ transition: { type: "fade", duration: 400 } })

    const first = createLiveMotion()
    beginLiveMotion(first, next, input(null))
    expect(first.transition).toBeNull()
    expect(liveMotionPending(first)).toBe(false)

    const motion = createLiveMotion()
    beginLiveMotion(motion, next, input(slide()))
    expect(motion.transition).toMatchObject({ type: "fade", startTime: 1000 })
    expect(motion.prev).not.toBeNull()
    expect(ctxCalls).toContain("drawImage") // outgoing frame snapshotted
    expect(liveMotionPending(motion)).toBe(true)

    ctxCalls.length = 0
    paintLiveTransition(fakeCtx(), 1920, 1080, motion, 1200)
    expect(motion.transition).not.toBeNull()

    paintLiveTransition(fakeCtx(), 1920, 1080, motion, 1400)
    expect(motion.transition).toBeNull()
    expect(liveMotionPending(motion)).toBe(false)
  })

  it("a cut (or no transition) never snapshots", () => {
    const motion = createLiveMotion()
    beginLiveMotion(
      motion,
      slide({ transition: { type: "cut", duration: 400 } }),
      input(slide())
    )
    expect(motion.transition).toBeNull()
    expect(motion.prev).toBeNull()
  })

  it("plays entry animations until complete, then renders the final state", () => {
    const motion = createLiveMotion()
    beginLiveMotion(
      motion,
      slide({ elements: [text({ animation: { entry: fade } })] as never }),
      input(null)
    )
    expect(liveMotionPending(motion)).toBe(true)
    const mid = liveMotionRenderOptions(motion)
    expect(mid.animationStates?.get("t1")).toBeDefined()

    advanceLiveMotion(motion, 1250)
    expect(liveMotionPending(motion)).toBe(true)

    advanceLiveMotion(motion, 1600)
    expect(liveMotionPending(motion)).toBe(false)
    expect(liveMotionRenderOptions(motion)).toEqual({})
  })

  it("a new slide resets the previous slide's motion", () => {
    const motion = createLiveMotion()
    beginLiveMotion(
      motion,
      slide({
        elements: [text({ animation: { entry: fade } })] as never,
        transition: { type: "fade", duration: 400 },
      }),
      input(slide())
    )
    expect(liveMotionPending(motion)).toBe(true)
    beginLiveMotion(motion, slide(), input(null))
    expect(motion.tracker).toBeNull()
    expect(motion.transition).toBeNull()
  })
})
