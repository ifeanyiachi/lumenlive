/**
 * TEMPORARY diagnostics for the YouTube on-air playback investigation (Program
 * preview not playing / Live display not resuming). Every line is tagged
 * `[yt-debug]` so it can be filtered in the console and grepped out later.
 * Remove this module and its call sites once the root cause is confirmed.
 *
 * Lines also go to the app log file (tauri-plugin-log, INFO) so they can be read
 * without DevTools — including from the audience output window, whose console
 * is separate.
 */

import { info } from "@tauri-apps/plugin-log"

const STATE_NAMES: Record<number, string> = {
  [-1]: "UNSTARTED",
  0: "ENDED",
  1: "PLAYING",
  2: "PAUSED",
  3: "BUFFERING",
  5: "CUED",
}

export function ytStateName(state: number | undefined): string {
  if (state == null) return "?"
  return STATE_NAMES[state] ?? String(state)
}

/** Short label for a player from its container id (yt-preview-… / yt-live-…). */
export function ytLabel(containerId: string): string {
  if (containerId.startsWith("yt-preview-")) return "PREVIEW"
  if (containerId.startsWith("yt-live-")) return "LIVE-DISPLAY"
  return containerId
}

export function ytDebug(source: string, message: string, data?: unknown) {
  const t = new Date().toISOString().slice(11, 23)
  const extra = data === undefined ? "" : ` ${JSON.stringify(data)}`
  const line = `[yt-debug] ${t} ${source}: ${message}${extra}`
  console.debug(line)
  void info(line).catch(() => {})
}

/** TEMP: same as {@link ytDebug} but tagged `[media-debug]` (media-clip investigation). */
export function mediaDebug(source: string, message: string, data?: unknown) {
  const t = new Date().toISOString().slice(11, 23)
  const extra = data === undefined ? "" : ` ${JSON.stringify(data)}`
  const line = `[media-debug] ${t} ${source}: ${message}${extra}`
  console.debug(line)
  void info(line).catch(() => {})
}
