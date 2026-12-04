/**
 * Cueing a live YouTube item from Program preview.
 *
 * The operator's workflow: while a video is on air, Program preview is a free
 * player — they seek, scrub and jump to markers there without touching the
 * audience. Pressing Play in Program preview (or Go Live) then sends that
 * position to the Live display and the output as a *jump* — a seek + play on
 * the players already running — rather than a re-take, which would reload the
 * video (black frame + re-buffer on the audience screen).
 */

import type { LiveWeb } from "@/types/broadcast"
import type { ClockSample } from "./playback-sync"

/**
 * True when the staged preview is the same YouTube video that is already on
 * air, so a take should jump the running players instead of reloading them.
 */
export function isSameLiveVideo(
  preview: Pick<LiveWeb, "isYouTube" | "videoId"> | null,
  live: Pick<LiveWeb, "isYouTube" | "videoId"> | null,
  isLive: boolean
): boolean {
  return (
    isLive &&
    !!preview &&
    !!live &&
    preview.isYouTube &&
    live.isYouTube &&
    !!preview.videoId &&
    preview.videoId === live.videoId
  )
}

/**
 * Where a "send to live" (Program preview Play / Go Live) should put the live
 * players: the preview player's position when it can report one, otherwise the
 * staged in-point (e.g. a preview that has just remounted and isn't ready yet).
 * Always rolling — sending to live means "play from here".
 */
export function liveCueTarget(
  previewClock: ClockSample | null,
  preview: Pick<LiveWeb, "startTime">,
  now: number
): ClockSample {
  if (previewClock) return { ...previewClock, playing: true }
  return { position: preview.startTime ?? 0, playing: true, sentAt: now }
}
