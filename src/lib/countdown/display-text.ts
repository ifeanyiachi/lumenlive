import type { CountdownTimer } from "@/types/alert"

/**
 * A timer's name (`label`) is for the operator only: it identifies the timer in
 * the app and never reaches an output. What the audience (or stage) sees with
 * the digits is `displayText`, gated by `showLabel`.
 */

/**
 * The text to draw with the timer, or undefined when there is none to draw
 * (switched off, or blank). Themed countdowns treat undefined as "keep the
 * theme's own heading" unless `showLabel` is false, which drops it.
 */
export function countdownDisplayText(
  timer: Pick<CountdownTimer, "displayText" | "showLabel">
): string | undefined {
  if (timer.showLabel === false) return undefined
  const text = timer.displayText?.trim()
  return text ? text : undefined
}

/**
 * Upgrade a timer saved before `displayText` existed. Those timers showed their
 * name on screen, so the name is copied into the on-screen text and nothing
 * changes on the output until the operator edits it. Timers that already have
 * the field (even blank) are returned unchanged.
 */
export function withDisplayText(timer: CountdownTimer): CountdownTimer {
  if (timer.displayText !== undefined) return timer
  return { ...timer, displayText: timer.label }
}
