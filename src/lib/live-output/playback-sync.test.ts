import { describe, expect, it } from "vitest"
import {
  MAX_PROJECTION_S,
  MEDIA_SYNC,
  YOUTUBE_SYNC,
  followClock,
  followMediaClock,
  followYouTubeClock,
  projectPosition,
  sampleYouTubeClock,
  snapMediaClock,
  snapYouTubeClock,
  type FollowableMedia,
  type SnappableMedia,
  type SnappableYouTube,
} from "./playback-sync"

describe("projectPosition", () => {
  it("advances a playing sample by its age", () => {
    expect(
      projectPosition({ position: 10, playing: true, sentAt: 1000 }, 1250)
    ).toBeCloseTo(10.25)
  })

  it("does not advance a paused sample", () => {
    expect(
      projectPosition({ position: 10, playing: false, sentAt: 1000 }, 5000)
    ).toBe(10)
  })

  it("uses the raw position when the sample has no timestamp", () => {
    expect(projectPosition({ position: 10, playing: true }, 5000)).toBe(10)
  })

  it("caps projection of stale samples and ignores negative age", () => {
    expect(
      projectPosition({ position: 10, playing: true, sentAt: 0 }, 60_000)
    ).toBe(10 + MAX_PROJECTION_S)
    expect(
      projectPosition({ position: 10, playing: true, sentAt: 2000 }, 1000)
    ).toBe(10)
  })
})

describe("followClock (media tuning)", () => {
  it("holds rate 1 inside the deadband", () => {
    expect(followClock(10, 10.02, true, MEDIA_SYNC)).toEqual({
      kind: "rate",
      rate: 1,
    })
  })

  it("speeds up when behind and slows down when ahead, proportionally", () => {
    const behind = followClock(10, 10.2, true, MEDIA_SYNC)
    const ahead = followClock(10.2, 10, true, MEDIA_SYNC)
    expect(behind.kind).toBe("rate")
    expect((behind as { rate: number }).rate).toBeCloseTo(1.1)
    expect(ahead.kind).toBe("rate")
    expect((ahead as { rate: number }).rate).toBeCloseTo(0.9)
    const small = followClock(10, 10.1, true, MEDIA_SYNC)
    expect((small as { rate: number }).rate).toBeCloseTo(1.05)
  })

  it("clamps the rate correction", () => {
    const r = followClock(10, 10.7, true, MEDIA_SYNC)
    expect(r).toEqual({ kind: "rate", rate: 1 + MEDIA_SYNC.maxRateDelta })
  })

  it("hard-seeks beyond the seek threshold", () => {
    expect(followClock(10, 12, true, MEDIA_SYNC)).toEqual({
      kind: "seek",
      position: 12,
    })
  })

  it("seeks to the exact frame when not rolling", () => {
    expect(followClock(10, 10.2, false, MEDIA_SYNC)).toEqual({
      kind: "seek",
      position: 10.2,
    })
    expect(followClock(10, 10.03, false, MEDIA_SYNC)).toEqual({
      kind: "rate",
      rate: 1,
    })
  })

  it("converges under repeated corrections instead of sawtoothing", () => {
    // Simulate a mirror 0.5s behind, corrected every 250ms echo.
    let local = 0
    let output = 0.5
    for (let i = 0; i < 40; i++) {
      const a = followClock(local, output, true, MEDIA_SYNC)
      const rate = a.kind === "rate" ? a.rate : 1
      if (a.kind === "seek") local = a.position
      local += 0.25 * rate
      output += 0.25
    }
    expect(Math.abs(output - local)).toBeLessThanOrEqual(MEDIA_SYNC.deadband)
  })
})

describe("followClock (YouTube tuning)", () => {
  it("ignores sub-second drift (positions are coarse) and never rate-nudges", () => {
    expect(followClock(10, 10.6, true, YOUTUBE_SYNC)).toEqual({
      kind: "rate",
      rate: 1,
    })
  })

  it("seeks past the threshold, but not within the cooldown", () => {
    expect(followClock(10, 12, true, YOUTUBE_SYNC)).toEqual({
      kind: "seek",
      position: 12,
    })
    expect(followClock(10, 12, true, YOUTUBE_SYNC, 500)).toEqual({
      kind: "rate",
      rate: 1,
    })
  })
})

describe("followYouTubeClock", () => {
  const player = (time: number, state: number) => {
    const seeks: number[] = []
    return {
      seeks,
      getCurrentTime: () => time,
      getPlayerState: () => state,
      seekTo: (s: number) => void seeks.push(s),
    }
  }
  const NEVER = Number.NEGATIVE_INFINITY

  it("does not seek on the echo's own age (projection keeps it in sync)", () => {
    // Echo 10.0 sampled 250ms ago; mirror at 10.25 is in sync.
    const p = player(10.25, 1)
    const last = followYouTubeClock(
      p,
      { position: 10, playing: true, sentAt: 750 },
      1000,
      NEVER
    )
    expect(p.seeks).toEqual([])
    expect(last).toBe(NEVER)
  })

  it("seeks a large gap and records the seek time", () => {
    const p = player(5, 1)
    const last = followYouTubeClock(
      p,
      { position: 10, playing: true, sentAt: 1000 },
      1000,
      NEVER
    )
    expect(p.seeks).toEqual([10])
    expect(last).toBe(1000)
  })

  it("respects the cooldown after a seek", () => {
    const p = player(5, 1)
    followYouTubeClock(
      p,
      { position: 10, playing: true, sentAt: 1000 },
      1000,
      0
    )
    expect(p.seeks).toEqual([])
  })

  it("leaves a buffering mirror alone", () => {
    const p = player(5, 3)
    followYouTubeClock(
      p,
      { position: 10, playing: true, sentAt: 1000 },
      1000,
      NEVER
    )
    expect(p.seeks).toEqual([])
  })

  it("aligns a cued mirror before it starts", () => {
    const p = player(0, 5)
    followYouTubeClock(
      p,
      { position: 0.8, playing: true, sentAt: 1000 },
      1000,
      NEVER
    )
    expect(p.seeks).toEqual([0.8])
  })
})

describe("snapMediaClock", () => {
  const media = (over: Partial<SnappableMedia> = {}) => {
    const calls: string[] = []
    const el: SnappableMedia = {
      currentTime: 10,
      playbackRate: 1.08,
      paused: false,
      play: () => {
        calls.push("play")
        return Promise.resolve()
      },
      pause: () => void calls.push("pause"),
      ...over,
    }
    return { el, calls }
  }

  it("jumps to the projected position even inside the deadband, at rate 1", () => {
    const { el, calls } = media({ currentTime: 10.01 })
    const t = snapMediaClock(
      el,
      { position: 10, playing: true, sentAt: 1000 },
      1100
    )
    expect(t).toBeCloseTo(10.1)
    expect(el.currentTime).toBeCloseTo(10.1)
    expect(el.playbackRate).toBe(1)
    expect(calls).toEqual([])
  })

  it("starts a paused mirror when the output is playing", () => {
    const { el, calls } = media({ paused: true })
    snapMediaClock(el, { position: 4, playing: true, sentAt: 0 }, 0)
    expect(calls).toEqual(["play"])
  })

  it("pauses a playing mirror on the output's exact paused frame", () => {
    const { el, calls } = media()
    snapMediaClock(el, { position: 4, playing: false, sentAt: 0 }, 9000)
    expect(el.currentTime).toBe(4)
    expect(calls).toEqual(["pause"])
  })
})

describe("snapYouTubeClock", () => {
  it("seeks regardless of buffering and matches the play state", () => {
    const calls: string[] = []
    const player: SnappableYouTube = {
      getCurrentTime: () => 10.2,
      getPlayerState: () => 3,
      seekTo: (s) => void calls.push(`seek:${s}`),
      playVideo: () => void calls.push("play"),
      pauseVideo: () => void calls.push("pause"),
    }
    const last = snapYouTubeClock(
      player,
      { position: 10, playing: true, sentAt: 1000 },
      1500
    )
    expect(calls).toEqual(["seek:10.5", "play"])
    expect(last).toBe(1500)
    snapYouTubeClock(player, { position: 7, playing: false, sentAt: 0 }, 0)
    expect(calls.slice(2)).toEqual(["seek:7", "pause"])
  })
})

describe("sampleYouTubeClock", () => {
  it("stamps the sample and treats buffering as playing", () => {
    expect(sampleYouTubeClock(42, 1, 900)).toEqual({
      position: 42,
      playing: true,
      sentAt: 900,
    })
    expect(sampleYouTubeClock(42, 3, 900).playing).toBe(true)
    expect(sampleYouTubeClock(42, 2, 900).playing).toBe(false)
    expect(sampleYouTubeClock(42, -1, 900).playing).toBe(false)
  })

  it("snaps a follower to exactly the sampled position", () => {
    const calls: string[] = []
    const player: SnappableYouTube = {
      getCurrentTime: () => 0,
      getPlayerState: () => 2,
      seekTo: (s) => void calls.push(`seek:${s}`),
      playVideo: () => void calls.push("play"),
      pauseVideo: () => void calls.push("pause"),
    }
    const now = 5000
    snapYouTubeClock(player, sampleYouTubeClock(30, 2, now), now)
    expect(calls).toEqual(["seek:30", "pause"])
  })
})

describe("followMediaClock", () => {
  const el = (over: Partial<FollowableMedia> = {}): FollowableMedia => ({
    currentTime: 10,
    playbackRate: 1,
    paused: false,
    ...over,
  })

  it("compares against the projected position, not the stale echo", () => {
    // Echo said 10.0 at t=1000; now t=1250 and the mirror is at 10.25 — in sync.
    const m = el({ currentTime: 10.25 })
    const a = followMediaClock(
      m,
      { position: 10, playing: true, sentAt: 1000 },
      1250
    )
    expect(a).toEqual({ kind: "rate", rate: 1 })
    expect(m.currentTime).toBe(10.25)
  })

  it("applies a rate nudge and resets it on seek", () => {
    const m = el()
    followMediaClock(m, { position: 10.2, playing: true, sentAt: 0 }, 0)
    expect(m.playbackRate).toBeCloseTo(1.1)
    followMediaClock(m, { position: 15, playing: true, sentAt: 0 }, 0)
    expect(m.currentTime).toBe(15)
    expect(m.playbackRate).toBe(1)
  })

  it("seeks a paused mirror that is about to start to the projected position", () => {
    const m = el({ paused: true, currentTime: 0 })
    followMediaClock(m, { position: 0.1, playing: true, sentAt: 1000 }, 1100)
    expect(m.currentTime).toBeCloseTo(0.2)
  })
})
