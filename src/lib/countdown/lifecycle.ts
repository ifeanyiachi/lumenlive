import type { ActiveCountdown, CountdownTimer } from "@/types/alert"
import { DEFAULT_COUNTDOWN } from "@/types/alert"
import { CONTENT_COLORS } from "@/lib/content-colors"
import { computeRemainingSeconds, resolveTargetEpoch } from "./timer"

/**
 * Pure helpers behind the countdown popover and editor: restarting a run,
 * projecting when it ends, nudging editor values, and building new/duplicated
 * timer presets. Kept out of the store/components so the behaviour is tested
 * here and the UI only wires it up.
 */

/** Longest duration the editor accepts: 999 minutes (matches the old field). */
export const MAX_TIMER_SECONDS = 999 * 60

/** The built-in timer every install ships with — editable, never deletable. */
export function isBuiltInTimer(timerId: string): boolean {
  return timerId === DEFAULT_COUNTDOWN.id
}

/** Clamp an editor duration to the accepted range (0 … {@link MAX_TIMER_SECONDS}). */
export function clampTimerSeconds(seconds: number): number {
  if (!Number.isFinite(seconds)) return 0
  return Math.min(MAX_TIMER_SECONDS, Math.max(0, Math.round(seconds)))
}

/**
 * Shift an "HH:MM" (24h) time-of-day by `deltaMinutes`, wrapping around
 * midnight. A malformed input is returned unchanged so the editor never turns a
 * half-typed value into garbage.
 */
export function shiftClockTime(time: string, deltaMinutes: number): string {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim())
  if (!match) return time
  const total = Number(match[1]) * 60 + Number(match[2]) + deltaMinutes
  const day = 24 * 60
  const wrapped = ((total % day) + day) % day
  const h = Math.floor(wrapped / 60)
  const m = wrapped % 60
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`
}

/**
 * An "HH:MM" time-of-day as a `Date` on a fixed reference day, for formatting a
 * clock timer's target ("Until 10:00 AM") without reading the current time
 * during render. `null` for a malformed or out-of-range time.
 */
export function clockTimeOfDay(time: string | undefined): Date | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time?.trim() ?? "")
  if (!match) return null
  const h = Number(match[1])
  const m = Number(match[2])
  if (h > 23 || m > 59) return null
  return new Date(2000, 0, 1, h, m, 0, 0)
}

/**
 * Epoch ms at which a countdown reaches zero, or `null` while a duration timer
 * is paused (its end time is undefined until it resumes). Clock timers end at
 * their (possibly adjusted) target regardless of pause.
 */
export function computeEndEpoch(
  countdown: ActiveCountdown,
  now: number
): number | null {
  if (countdown.mode === "clock" && countdown.targetEpochMs != null) {
    return countdown.targetEpochMs
  }
  if (countdown.state === "paused") return null
  return now + computeRemainingSeconds(countdown, now) * 1000
}

/**
 * The length a duration run started with — what "Restart" returns to. A run
 * records it at start (`initialDurationSeconds`) because ± adjustments mutate
 * `durationSeconds` and a quick-start may differ from the saved timer; runs
 * from before that field existed fall back to the timer's saved duration.
 */
export function initialRunSeconds(
  countdown: ActiveCountdown,
  timer: CountdownTimer
): number {
  return countdown.initialDurationSeconds ?? timer.durationSeconds
}

/**
 * A fresh copy of `countdown` restarted at `now`: un-paused, pause history
 * cleared, duration reset to its starting length (dropping any ± adjustments).
 * A clock run re-resolves its target from the timer's time-of-day, which also
 * undoes any earlier/later nudges. Identity (`id`, `timerId`) is preserved so
 * outputs update the existing countdown in place.
 */
export function restartedCountdown(
  countdown: ActiveCountdown,
  timer: CountdownTimer,
  now: number
): ActiveCountdown {
  const base: ActiveCountdown = {
    ...countdown,
    startedAt: now,
    state: "running",
    pausedAt: undefined,
    accumulatedPausedMs: 0,
  }
  if (countdown.mode === "clock") {
    const target = timer.targetTime
      ? resolveTargetEpoch(timer.targetTime, now)
      : null
    return { ...base, targetEpochMs: target ?? countdown.targetEpochMs }
  }
  return { ...base, durationSeconds: initialRunSeconds(countdown, timer) }
}

/** Defaults for a brand-new timer preset (a 5-minute, centered, custom box). */
export function createTimerDraft(id: string, label: string): CountdownTimer {
  return {
    id,
    label,
    mode: "duration",
    durationSeconds: 300,
    targetTime: "10:00",
    format: "mm:ss",
    styleMode: "custom",
    backgroundColor: CONTENT_COLORS.black70,
    textColor: CONTENT_COLORS.white,
    fontSize: 64,
    fontFamily: "Inter",
    position: "center",
    displayText: "",
    showLabel: true,
    endAction: "flash",
  }
}

/** A copy of `timer` under a new id and label; every setting is carried over. */
export function duplicateTimer(
  timer: CountdownTimer,
  id: string,
  label: string
): CountdownTimer {
  return { ...structuredClone(timer), id, label }
}
