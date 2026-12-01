/**
 * Parsing for the operator-typed time amounts used by the countdown controls —
 * the "± Custom" tray (add/remove an arbitrary amount), the editor's duration
 * field and its warning thresholds. Pure: no React/Zustand/Tauri.
 *
 * Accepted shapes (case-insensitive, surrounding whitespace ignored):
 *  - clock style:  "2:30" (m:ss), "1:02:30" (h:mm:ss) — seconds/minutes after
 *                  the first part must be 0–59, the leading part is unbounded.
 *  - unit style:   "90s", "2m", "1h", "2m30s", "1h 15m", "2.5m", "5 min",
 *                  "30 sec" — units may repeat in any order and are summed.
 *  - bare number:  "5", "2.5" — read as MINUTES, because that is what an
 *                  operator means when they type a lone number mid-service.
 *
 * A single leading "+" or "-"/"−" is tolerated and ignored: the caller decides
 * direction (Add vs Remove), so the parser only ever returns a magnitude.
 *
 * Unit words are English-only on purpose — the short forms (h/m/s) are what the
 * UI hints advertise and are understood across the supported locales.
 */

/** Hard ceiling for a single typed amount: one day. */
export const MAX_AMOUNT_SECONDS = 24 * 60 * 60

const UNIT_SECONDS: Record<string, number> = {
  h: 3600,
  hr: 3600,
  hrs: 3600,
  hour: 3600,
  hours: 3600,
  m: 60,
  min: 60,
  mins: 60,
  minute: 60,
  minutes: 60,
  s: 1,
  sec: 1,
  secs: 1,
  second: 1,
  seconds: 1,
}

const UNIT_TOKEN = /(\d+(?:\.\d+)?)\s*([a-z]+)\s*/y

/**
 * Parse an operator-typed amount to whole seconds. Returns `null` for anything
 * malformed, zero, or above {@link MAX_AMOUNT_SECONDS}.
 */
export function parseAmount(input: string): number | null {
  const text = input
    .trim()
    .toLowerCase()
    .replace(/^[+\-−]\s*/, "")
  if (text === "") return null

  let seconds: number | null
  if (text.includes(":")) seconds = parseClockStyle(text)
  else if (/^\d+(?:\.\d+)?$/.test(text)) seconds = Number(text) * 60
  else seconds = parseUnitStyle(text)

  if (seconds == null) return null
  const rounded = Math.round(seconds)
  if (rounded <= 0 || rounded > MAX_AMOUNT_SECONDS) return null
  return rounded
}

function parseClockStyle(text: string): number | null {
  const parts = text.split(":")
  if (parts.length < 2 || parts.length > 3) return null
  if (!parts.every((p) => /^\d+$/.test(p))) return null
  const nums = parts.map(Number)
  // Every part after the first is a base-60 digit pair.
  if (nums.slice(1).some((n) => n > 59)) return null
  return nums.reduce((total, n) => total * 60 + n, 0)
}

function parseUnitStyle(text: string): number | null {
  UNIT_TOKEN.lastIndex = 0
  let total = 0
  let matched = false
  while (UNIT_TOKEN.lastIndex < text.length) {
    const match = UNIT_TOKEN.exec(text)
    if (!match) return null
    const unit = UNIT_SECONDS[match[2]]
    if (unit == null) return null
    total += Number(match[1]) * unit
    matched = true
  }
  return matched ? total : null
}
