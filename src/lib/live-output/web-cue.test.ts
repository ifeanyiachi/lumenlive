import { describe, expect, it } from "vitest"
import { isSameLiveVideo, liveCueTarget } from "./web-cue"

const yt = (videoId?: string) => ({ isYouTube: true, videoId })

describe("isSameLiveVideo", () => {
  it("is true only for the same YouTube video while on air", () => {
    expect(isSameLiveVideo(yt("a"), yt("a"), true)).toBe(true)
    expect(isSameLiveVideo(yt("a"), yt("a"), false)).toBe(false)
    expect(isSameLiveVideo(yt("a"), yt("b"), true)).toBe(false)
    expect(isSameLiveVideo(yt("a"), null, true)).toBe(false)
    expect(isSameLiveVideo(null, yt("a"), true)).toBe(false)
  })

  it("never matches non-YouTube or id-less items", () => {
    expect(isSameLiveVideo(yt(), yt(), true)).toBe(false)
    expect(
      isSameLiveVideo(
        { isYouTube: false, videoId: "a" },
        { isYouTube: false, videoId: "a" },
        true
      )
    ).toBe(false)
  })
})

describe("liveCueTarget", () => {
  it("uses the preview's clock and forces playing", () => {
    expect(
      liveCueTarget(
        { position: 42, playing: false, sentAt: 100 },
        { startTime: 5 },
        200
      )
    ).toEqual({ position: 42, playing: true, sentAt: 100 })
  })

  it("falls back to the staged in-point, then zero", () => {
    expect(liveCueTarget(null, { startTime: 5 }, 200)).toEqual({
      position: 5,
      playing: true,
      sentAt: 200,
    })
    expect(liveCueTarget(null, {}, 200).position).toBe(0)
  })
})
