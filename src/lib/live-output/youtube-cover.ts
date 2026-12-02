/**
 * When a YouTube surface must hide the embed behind a plain cover.
 *
 * `controls: 0` removes the control bar but not YouTube's own big centre play
 * button, which the embed draws whenever the video is cued (never started) and
 * its replay button on the end screen. Neither belongs on the audience output
 * or the operator monitors, and the iframe is cross-origin so it can't be
 * styled away — so every surface covers the iframe until the video first
 * plays, and again once it ends. Pausing mid-video keeps the frame visible:
 * with controls off the embed shows no overlay there, and a paused frame is
 * what the operator expects to see.
 */

import { YT_PLAYING } from "./playback-sync"

/** YouTube IFrame API `PlayerState.ENDED`. */
export const YT_ENDED = 0

/**
 * Advance the "has started" flag on a player state change: set on the first
 * PLAYING, cleared on ENDED, otherwise unchanged (BUFFERING/PAUSED/CUED keep
 * whatever came before). Callers reset it to `false` when loading a new video.
 */
export function nextYouTubeStarted(started: boolean, state: number): boolean {
  if (state === YT_PLAYING) return true
  if (state === YT_ENDED) return false
  return started
}
