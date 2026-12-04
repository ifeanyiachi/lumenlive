import { describe, expect, it } from "vitest"
import {
  SEEK_SETTLE_TIMEOUT_MS,
  settleSeekPosition,
  type PendingSeek,
} from "./youtube-seek"

describe("settleSeekPosition", () => {
  const pending: PendingSeek = { target: 120, at: 1_000 }

  it("passes the reported time through when no seek is pending", () => {
    expect(settleSeekPosition(42, null, 5_000)).toEqual({
      time: 42,
      pending: null,
    })
  })

  it("holds the target while the player still reports the pre-seek time", () => {
    expect(settleSeekPosition(30, pending, 1_250)).toEqual({
      time: 120,
      pending,
    })
  })

  it("holds the target for a backward seek too", () => {
    const back: PendingSeek = { target: 10, at: 1_000 }
    expect(settleSeekPosition(95, back, 1_250)).toEqual({
      time: 10,
      pending: back,
    })
  })

  it("settles once the player reports the target", () => {
    expect(settleSeekPosition(120, pending, 1_250)).toEqual({
      time: 120,
      pending: null,
    })
  })

  it("settles on a landing slightly before the target", () => {
    expect(settleSeekPosition(119.7, pending, 1_250).pending).toBeNull()
  })

  it("settles when playback has advanced past the target since the seek", () => {
    // 1.5s after the seek a playing video is ~1.5s past it.
    expect(settleSeekPosition(121.5, pending, 2_500)).toEqual({
      time: 121.5,
      pending: null,
    })
  })

  it("does not accept a time far past what playback could reach", () => {
    expect(settleSeekPosition(130, pending, 1_250).pending).toBe(pending)
  })

  it("gives up after the timeout so a refused seek can't pin the playhead", () => {
    expect(
      settleSeekPosition(30, pending, 1_000 + SEEK_SETTLE_TIMEOUT_MS)
    ).toEqual({ time: 30, pending: null })
  })
})
