import { describe, expect, it } from "vitest"
import type { ActiveCountdown, CountdownTimer } from "@/types/alert"
import { DEFAULT_COUNTDOWN } from "@/types/alert"
import {
  MAX_TIMER_SECONDS,
  clampTimerSeconds,
  clockTimeOfDay,
  computeEndEpoch,
  createTimerDraft,
  duplicateTimer,
  initialRunSeconds,
  isBuiltInTimer,
  restartedCountdown,
  shiftClockTime,
} from "./lifecycle"
import { computeRemainingSeconds, resolveTargetEpoch } from "./timer"

const T0 = new Date(2026, 11, 6, 9, 0, 0).getTime()

const run: ActiveCountdown = {
  id: "run-1",
  timerId: "sermon",
  mode: "duration",
  startedAt: T0,
  durationSeconds: 2100,
  initialDurationSeconds: 2100,
  state: "running",
  accumulatedPausedMs: 0,
}

const sermon: CountdownTimer = {
  ...createTimerDraft("sermon", "Sermon"),
  durationSeconds: 2100,
}

describe("isBuiltInTimer", () => {
  it("is true only for the shipped default timer", () => {
    expect(isBuiltInTimer(DEFAULT_COUNTDOWN.id)).toBe(true)
    expect(isBuiltInTimer("sermon")).toBe(false)
  })
})

describe("clampTimerSeconds", () => {
  it.each([
    [-5, 0],
    [0, 0],
    [90.4, 90],
    [MAX_TIMER_SECONDS + 1, MAX_TIMER_SECONDS],
    [Number.NaN, 0],
    [Number.POSITIVE_INFINITY, 0],
  ])("clamps %d to %d", (input, expected) => {
    expect(clampTimerSeconds(input)).toBe(expected)
  })
})

describe("shiftClockTime", () => {
  it.each([
    ["10:00", 5, "10:05"],
    ["10:00", -5, "09:55"],
    ["23:58", 5, "00:03"],
    ["00:02", -5, "23:57"],
    ["9:30", 30, "10:00"],
    ["10:00", 24 * 60, "10:00"],
  ])("shifts %s by %d to %s", (time, delta, expected) => {
    expect(shiftClockTime(time, delta)).toBe(expected)
  })

  it("leaves malformed input untouched", () => {
    expect(shiftClockTime("10:0", 5)).toBe("10:0")
    expect(shiftClockTime("", 5)).toBe("")
  })
})

describe("clockTimeOfDay", () => {
  it("maps HH:MM onto a fixed reference day", () => {
    const d = clockTimeOfDay("9:05")
    expect(d?.getHours()).toBe(9)
    expect(d?.getMinutes()).toBe(5)
    expect(clockTimeOfDay("23:59")?.getHours()).toBe(23)
  })

  it.each([undefined, "", "24:00", "10:60", "10", "ten"])(
    "rejects %j",
    (input) => {
      expect(clockTimeOfDay(input)).toBeNull()
    }
  )
})

describe("computeEndEpoch", () => {
  it("projects a running duration timer from now plus remaining", () => {
    const now = T0 + 60_000
    expect(computeEndEpoch(run, now)).toBe(T0 + 2100 * 1000)
  })

  it("accounts for completed pauses", () => {
    const resumed = { ...run, accumulatedPausedMs: 30_000 }
    expect(computeEndEpoch(resumed, T0 + 60_000)).toBe(T0 + 2130 * 1000)
  })

  it("is null while a duration timer is paused", () => {
    const paused: ActiveCountdown = {
      ...run,
      state: "paused",
      pausedAt: T0 + 1000,
    }
    expect(computeEndEpoch(paused, T0 + 5000)).toBeNull()
  })

  it("is the target for a clock timer, even when marked paused", () => {
    const clock: ActiveCountdown = {
      ...run,
      mode: "clock",
      targetEpochMs: T0 + 3_600_000,
      state: "paused",
    }
    expect(computeEndEpoch(clock, T0)).toBe(T0 + 3_600_000)
  })
})

describe("initialRunSeconds", () => {
  it("prefers the run's recorded start length", () => {
    expect(
      initialRunSeconds({ ...run, initialDurationSeconds: 180 }, sermon)
    ).toBe(180)
  })

  it("falls back to the timer's saved duration for older runs", () => {
    const legacy = { ...run, initialDurationSeconds: undefined }
    expect(initialRunSeconds(legacy, sermon)).toBe(2100)
  })
})

describe("restartedCountdown", () => {
  it("drops adjustments and pause history and restarts at now", () => {
    const adjusted: ActiveCountdown = {
      ...run,
      durationSeconds: 2400,
      state: "paused",
      pausedAt: T0 + 50_000,
      accumulatedPausedMs: 20_000,
    }
    const now = T0 + 600_000
    const restarted = restartedCountdown(adjusted, sermon, now)
    expect(restarted).toEqual({
      ...run,
      startedAt: now,
      durationSeconds: 2100,
      state: "running",
      pausedAt: undefined,
      accumulatedPausedMs: 0,
    })
    expect(computeRemainingSeconds(restarted, now)).toBe(2100)
  })

  it("restarts a quick-start run at its own length, not the timer's", () => {
    const quick = { ...run, durationSeconds: 200, initialDurationSeconds: 180 }
    expect(restartedCountdown(quick, sermon, T0).durationSeconds).toBe(180)
  })

  it("re-resolves a clock run's target from the timer time-of-day", () => {
    const clockTimer = {
      ...sermon,
      mode: "clock" as const,
      targetTime: "10:00",
    }
    const clock: ActiveCountdown = {
      ...run,
      mode: "clock",
      targetEpochMs: (resolveTargetEpoch("10:00", T0) ?? 0) + 120_000,
    }
    const restarted = restartedCountdown(clock, clockTimer, T0 + 1000)
    expect(restarted.targetEpochMs).toBe(resolveTargetEpoch("10:00", T0 + 1000))
    expect(restarted.id).toBe(clock.id)
  })

  it("keeps the old target when the timer has no valid time", () => {
    const clock: ActiveCountdown = {
      ...run,
      mode: "clock",
      targetEpochMs: T0 + 5000,
    }
    const restarted = restartedCountdown(
      clock,
      { ...sermon, mode: "clock", targetTime: "nope" },
      T0
    )
    expect(restarted.targetEpochMs).toBe(T0 + 5000)
  })
})

describe("createTimerDraft / duplicateTimer", () => {
  it("builds a 5-minute custom draft", () => {
    const draft = createTimerDraft("id-1", "New timer")
    expect(draft).toMatchObject({
      id: "id-1",
      label: "New timer",
      mode: "duration",
      durationSeconds: 300,
      styleMode: "custom",
      position: "center",
      endAction: "flash",
    })
  })

  it("copies every setting under a new identity without sharing objects", () => {
    const source = { ...sermon, warnSeconds: 300, dangerSeconds: 60 }
    const copy = duplicateTimer(source, "copy-id", "Sermon copy")
    expect(copy).toEqual({ ...source, id: "copy-id", label: "Sermon copy" })
    expect(copy).not.toBe(source)
  })
})
