import { describe, expect, it } from "vitest"
import { nextYouTubeStarted, YT_ENDED } from "./youtube-cover"
import { YT_BUFFERING, YT_PLAYING } from "./playback-sync"

const UNSTARTED = -1
const PAUSED = 2
const CUED = 5

describe("nextYouTubeStarted", () => {
  it("stays covered while cued, unstarted or buffering before the first play", () => {
    for (const state of [UNSTARTED, CUED, YT_BUFFERING, PAUSED]) {
      expect(nextYouTubeStarted(false, state)).toBe(false)
    }
  })

  it("uncovers on the first PLAYING", () => {
    expect(nextYouTubeStarted(false, YT_PLAYING)).toBe(true)
  })

  it("stays uncovered through pause and re-buffering mid-video", () => {
    for (const state of [PAUSED, YT_BUFFERING, CUED]) {
      expect(nextYouTubeStarted(true, state)).toBe(true)
    }
  })

  it("covers again on ENDED (the end screen carries a replay button)", () => {
    expect(nextYouTubeStarted(true, YT_ENDED)).toBe(false)
  })
})
