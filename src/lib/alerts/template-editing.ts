import type { ActiveAlert, AlertTemplate } from "@/types/alert"
import { hexToRgb } from "@/lib/color/color"
import { CONTENT_COLORS } from "@/lib/content-colors"

/**
 * Pure helpers behind the alert popover and template editor.
 *
 * The editor presents a template's `style` + `position` pair as one of four
 * named layouts, because that's how operators think about it ("a lower third",
 * "a banner across the top") and because two of the six raw combinations look
 * identical on output (fullscreen ignores position). Lower thirds are always
 * offered at the bottom; an old top lower-third still reads as "lower-third" so
 * the editor never shows nothing selected.
 */

export type AlertLayout =
  "top-banner" | "bottom-banner" | "lower-third" | "fullscreen"

export const ALERT_LAYOUTS: readonly AlertLayout[] = [
  "top-banner",
  "bottom-banner",
  "lower-third",
  "fullscreen",
]

export function alertLayoutOf(
  template: Pick<AlertTemplate, "style" | "position">
): AlertLayout {
  if (template.style === "fullscreen") return "fullscreen"
  if (template.style === "lower-third") return "lower-third"
  return template.position === "top" ? "top-banner" : "bottom-banner"
}

export function alertLayoutPatch(
  layout: AlertLayout
): Pick<AlertTemplate, "style" | "position"> {
  switch (layout) {
    case "top-banner":
      return { style: "banner", position: "top" }
    case "bottom-banner":
      return { style: "banner", position: "bottom" }
    case "lower-third":
      return { style: "lower-third", position: "bottom" }
    case "fullscreen":
      return { style: "fullscreen", position: "bottom" }
  }
}

/** WCAG relative luminance of a `#rrggbb` colour (invalid input reads as black). */
function relativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex)
  const lin = (c: number) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/**
 * White or black, whichever contrasts more with `background`. Picking a
 * background swatch sets the text colour with this, so an operator choosing
 * yellow doesn't end up with unreadable white text on the projector.
 */
export function readableTextColor(background: string): string {
  const l = relativeLuminance(background)
  const vsWhite = 1.05 / (l + 0.05)
  const vsBlack = (l + 0.05) / 0.05
  return vsWhite >= vsBlack ? CONTENT_COLORS.white : CONTENT_COLORS.black
}

/** Duration presets in ms; 0 means the alert stays until taken down. */
export const ALERT_DURATION_PRESETS_MS: readonly number[] = [
  5000, 10000, 15000, 20000, 30000, 0,
]

/**
 * The duration choices to show for a template: the presets, plus the template's
 * own value when it's a custom one (an older or imported template), kept in
 * ascending order with "until taken down" (0) last.
 */
export function alertDurationOptions(current: number): number[] {
  const timed = ALERT_DURATION_PRESETS_MS.filter((d) => d > 0)
  if (current > 0 && !timed.includes(current)) timed.push(current)
  timed.sort((a, b) => a - b)
  return [...timed, 0]
}

export interface AlertCountdown {
  /** Milliseconds left on screen, never negative. */
  remainingMs: number
  /** Share of the on-screen time still left, 1 → 0. */
  fraction: number
}

/**
 * Time left for an on-air alert at `now`, or null when it has no timer
 * (duration 0 — it stays until someone takes it down).
 */
export function alertCountdown(
  alert: Pick<ActiveAlert, "startedAt" | "duration">,
  now: number
): AlertCountdown | null {
  if (alert.duration <= 0) return null
  const remainingMs = Math.max(0, alert.startedAt + alert.duration - now)
  return { remainingMs, fraction: remainingMs / alert.duration }
}

/** `m:ss`, rounding up so a countdown shows 0:01 until it really ends. */
export function formatTimeLeft(ms: number): string {
  const total = Math.ceil(Math.max(0, ms) / 1000)
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${String(s).padStart(2, "0")}`
}
