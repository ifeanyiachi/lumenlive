/**
 * Clock-following for the operator monitors (Program preview + Live display).
 *
 * The audience output window is the single playback clock; each monitor is an
 * independent player that mirrors it from a ~4Hz position echo. Naively hard-
 * seeking whenever the two differ by a fixed threshold never converges:
 *
 * - the echo is already old when it arrives (sampling interval + IPC), so a
 *   seek lands behind, and seeking itself stalls decode for a moment — the
 *   mirror ends up behind again and re-seeks (a permanent sawtooth lag);
 * - drift under the threshold is never corrected at all.
 *
 * So the echo carries the wall-clock time it was sampled (`sentAt`, `Date.now()`
 * — shared by every window on the machine) and is projected forward to "now"
 * before comparing. Small drift is closed smoothly by nudging `playbackRate`;
 * only a large gap (a real seek, a stall) is hard-seeked. YouTube players have
 * coarse positions and re-buffer on every seek, and don't offer fine-grained
 * rates, so they use a wide seek-only window with a cooldown instead.
 */

/** A position echo from the output window. */
export interface ClockSample {
  /** Output position, in seconds, at `sentAt`. */
  position: number
  playing: boolean
  /** Wall-clock ms (`Date.now()`) the position was sampled. Absent on old echoes. */
  sentAt?: number
}

export interface SyncTuning {
  /** Drift (s) ignored while playing — rate returns to 1 inside it. */
  deadband: number
  /** Drift (s) above which a hard seek is used instead of rate correction. */
  seekThreshold: number
  /** Rate delta per second of drift (proportional controller gain). 0 = no rate correction. */
  gain: number
  /** Maximum |playbackRate − 1| applied while correcting. */
  maxRateDelta: number
  /** Drift (s) tolerated when the output is paused (or the mirror is starting) before seeking. */
  pausedTolerance: number
  /** Minimum ms between seeks, so a seek's own stall isn't chased by another. */
  seekCooldownMs: number
}

/** Local `<video>`/`<audio>` mirrors: precise positions, cheap fine-grained rate. */
export const MEDIA_SYNC: SyncTuning = {
  deadband: 0.03,
  seekThreshold: 0.75,
  gain: 0.5,
  maxRateDelta: 0.1,
  pausedTolerance: 0.05,
  seekCooldownMs: 0,
}

/**
 * YouTube mirrors: positions are only ~250ms-accurate and every seek re-buffers,
 * so a tight threshold would seek constantly. Seek-only, wide, rate-limited.
 */
export const YOUTUBE_SYNC: SyncTuning = {
  deadband: 1,
  seekThreshold: 1,
  gain: 0,
  maxRateDelta: 0,
  pausedTolerance: 0.5,
  seekCooldownMs: 2000,
}

/**
 * Cap on how far a sample is projected forward. A sample older than this is
 * stale (output stalled, window throttled); extrapolating further would invent
 * progress the output never made.
 */
export const MAX_PROJECTION_S = 1

/** Estimate the output's position now by advancing a playing sample by its age. */
export function projectPosition(sample: ClockSample, now: number): number {
  if (!sample.playing || sample.sentAt == null) return sample.position
  const age = (now - sample.sentAt) / 1000
  return sample.position + Math.min(Math.max(age, 0), MAX_PROJECTION_S)
}

export type SyncAction =
  { kind: "seek"; position: number } | { kind: "rate"; rate: number }

/**
 * Decide how a mirror at `local` should follow the output's projected `target`.
 * `playing` is whether both are (or are about to be) rolling: a paused output —
 * or a mirror that is just starting — wants position accuracy, not a rate ramp.
 * Always returns rate 1 alongside a seek (callers reset the rate on seek).
 */
export function followClock(
  local: number,
  target: number,
  playing: boolean,
  tuning: SyncTuning,
  msSinceLastSeek = Number.POSITIVE_INFINITY
): SyncAction {
  const drift = target - local // > 0: mirror is behind
  const abs = Math.abs(drift)
  const canSeek = msSinceLastSeek >= tuning.seekCooldownMs
  if (!playing) {
    return abs > tuning.pausedTolerance && canSeek
      ? { kind: "seek", position: target }
      : { kind: "rate", rate: 1 }
  }
  if (abs > tuning.seekThreshold) {
    return canSeek
      ? { kind: "seek", position: target }
      : { kind: "rate", rate: 1 }
  }
  if (abs <= tuning.deadband || tuning.gain === 0)
    return { kind: "rate", rate: 1 }
  const delta = Math.min(
    Math.max(drift * tuning.gain, -tuning.maxRateDelta),
    tuning.maxRateDelta
  )
  return { kind: "rate", rate: 1 + delta }
}

/** The slice of `HTMLMediaElement` the follower drives (fakeable in tests). */
export interface FollowableMedia {
  currentTime: number
  playbackRate: number
  paused: boolean
}

/**
 * Align a local media element to an output echo: seek or rate-nudge per
 * {@link followClock} with {@link MEDIA_SYNC}. A paused element about to start
 * is treated as "not yet playing" so it starts from the projected position
 * rather than ramping toward it. Returns the action taken.
 */
export function followMediaClock(
  el: FollowableMedia,
  sample: ClockSample,
  now: number,
  tuning: SyncTuning = MEDIA_SYNC
): SyncAction {
  const target = projectPosition(sample, now)
  const rolling = sample.playing && !el.paused
  const action = followClock(el.currentTime, target, rolling, tuning)
  if (action.kind === "seek") {
    try {
      el.currentTime = action.position
    } catch {
      /* not seekable yet */
    }
    if (el.playbackRate !== 1) el.playbackRate = 1
  } else if (el.playbackRate !== action.rate) {
    el.playbackRate = action.rate
  }
  return action
}

/** A media element the operator's Sync button can drive fully. */
export interface SnappableMedia extends FollowableMedia {
  play(): Promise<void>
  pause(): void
}

/**
 * Hard sync (the operator's Sync button): jump straight to the output's
 * projected position at normal rate and match its play state — no deadband, no
 * rate easing. Returns the position snapped to.
 */
export function snapMediaClock(
  el: SnappableMedia,
  sample: ClockSample,
  now: number
): number {
  const target = projectPosition(sample, now)
  try {
    el.currentTime = target
  } catch {
    /* not seekable yet */
  }
  el.playbackRate = 1
  if (sample.playing && el.paused) void el.play().catch(() => {})
  else if (!sample.playing && !el.paused) el.pause()
  return target
}

/** YouTube IFrame API player states used here (`YT.PlayerState`). */
export const YT_PLAYING = 1
export const YT_BUFFERING = 3

/** The slice of a YouTube IFrame player the follower drives (fakeable in tests). */
export interface FollowableYouTube {
  getCurrentTime(): number
  getPlayerState(): number
  seekTo(seconds: number, allowSeekAhead: boolean): void
}

/**
 * Align a YouTube mirror's position to an output echo with {@link YOUTUBE_SYNC}
 * (seek-only, wide threshold, cooldown). Play/pause stays with the caller, which
 * owns the start/stop policy. While the mirror is buffering its position isn't
 * advancing, so no correction is attempted — chasing a stall with another seek
 * is exactly what made it re-buffer forever. Returns the updated last-seek time.
 */
export function followYouTubeClock(
  player: FollowableYouTube,
  sample: ClockSample,
  now: number,
  lastSeekAt: number
): number {
  const state = player.getPlayerState()
  if (state === YT_BUFFERING) return lastSeekAt
  const rolling = sample.playing && state === YT_PLAYING
  const action = followClock(
    player.getCurrentTime(),
    projectPosition(sample, now),
    rolling,
    YOUTUBE_SYNC,
    now - lastSeekAt
  )
  if (action.kind !== "seek") return lastSeekAt
  player.seekTo(action.position, true)
  return now
}

/**
 * A clock sample taken from a local YouTube player, for driving other players
 * to it (the Live display's Sync uses the Program preview as the reference).
 * A buffering player counts as playing: it's mid-seek or starting and about to
 * roll, so its followers should roll too rather than pause.
 */
export function sampleYouTubeClock(
  position: number,
  playerState: number,
  now: number
): ClockSample {
  return {
    position,
    playing: playerState === YT_PLAYING || playerState === YT_BUFFERING,
    sentAt: now,
  }
}

/** A YouTube player the operator's Sync button can drive fully. */
export interface SnappableYouTube extends FollowableYouTube {
  playVideo(): void
  pauseVideo(): void
}

/**
 * Hard sync for a YouTube mirror: seek to the output's projected position
 * regardless of threshold, cooldown or buffering, and match its play state.
 * Returns the seek time, to feed back as the follower's `lastSeekAt` so it
 * doesn't immediately chase the re-buffer this seek causes.
 */
export function snapYouTubeClock(
  player: SnappableYouTube,
  sample: ClockSample,
  now: number
): number {
  player.seekTo(projectPosition(sample, now), true)
  if (sample.playing) player.playVideo()
  else player.pauseVideo()
  return now
}
