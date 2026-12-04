/**
 * Holding a YouTube player's reported position on a seek target until the
 * player catches up.
 *
 * The IFrame API's `getCurrentTime()` doesn't query the video — it returns a
 * value the cross-origin iframe last posted back over `postMessage`. Right
 * after `seekTo` that cache still holds the pre-seek position (and while paused
 * the iframe posts rarely), so a position poll snapped the playhead back to
 * where it was, then later jumped it forward again: the seek never appeared to
 * land where the operator released it, and relative jumps (±/markers) computed
 * from that stale position went to the wrong place.
 *
 * A pending seek is resolved once the reported time is plausibly the result of
 * that seek — at or just past the target, allowing for playback since — or
 * after a timeout, so a seek the player refused or clamped can't pin the
 * playhead forever.
 */

export interface PendingSeek {
  /** Requested position, in seconds. */
  target: number
  /** `Date.now()` when the seek was issued. */
  at: number
}

/** Give up holding the target after this long and trust the player again. */
export const SEEK_SETTLE_TIMEOUT_MS = 3000

/**
 * Slack around the target, in seconds. YouTube lands a little either side of
 * the requested time (keyframe / sample alignment).
 */
export const SEEK_SETTLE_TOLERANCE_S = 0.5

/**
 * Resolve a polled position against a pending seek. Returns the time to show
 * and the pending seek to keep (`null` once settled).
 */
export function settleSeekPosition(
  reported: number,
  pending: PendingSeek | null,
  now: number
): { time: number; pending: PendingSeek | null } {
  if (!pending) return { time: reported, pending: null }
  const elapsedMs = now - pending.at
  if (elapsedMs >= SEEK_SETTLE_TIMEOUT_MS) {
    return { time: reported, pending: null }
  }
  // A playing video may have advanced since the seek; a paused one sits at it.
  const low = pending.target - SEEK_SETTLE_TOLERANCE_S
  const high =
    pending.target + Math.max(0, elapsedMs) / 1000 + SEEK_SETTLE_TOLERANCE_S
  if (reported >= low && reported <= high) {
    return { time: reported, pending: null }
  }
  return { time: pending.target, pending }
}
