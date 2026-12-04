import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { cn } from "@/lib/utils"
import { safeFileSrc } from "@/lib/media/safe-file-src"
import { nativeLoopEnabled } from "@/lib/media/loop-mode"
import {
  followMediaClock,
  snapMediaClock,
} from "@/lib/live-output/playback-sync"
import { useMonitorSync } from "@/hooks/use-monitor-sync"
import { MonitorSyncButton } from "@/components/panels/monitor-sync-button"
import { resumePosition } from "@/lib/live-output/transport"
import { useBroadcastStore } from "@/stores"
import {
  BROADCAST_EVENTS,
  type MediaProgressPayload,
} from "@/services/broadcast-content-gateway"
import type { LiveMedia } from "@/stores/broadcast-store"
import { useTauriEvent } from "@/hooks/use-tauri-event"
import { mediaFitStyle } from "@/lib/media-fit"
import { MediaFitBackdrop } from "@/components/media/media-fit-backdrop"
import { RepeatIcon, MusicIcon, PauseIcon, PlayIcon } from "lucide-react"
// TEMP media-debug
import { mediaDebug } from "@/services/yt-debug"

/**
 * Operator monitor for the live media item. Renders a muted mirror of the
 * output plus a single loop-toggle control. Playback rolls automatically when
 * the clip reaches air (see the auto-start effect). The seek scrubber and
 * jump-to-marker chips now live in the Program preview (MediaPreview), which
 * drives the audience output; this mirror follows that true output position via
 * a drift correction so the live display stays faithful to air.
 */
export function LiveMediaMonitor({
  media,
  onAir,
}: {
  media: LiveMedia
  onAir: boolean
}) {
  const { t } = useTranslation("panels")
  const mediaRef = useRef<HTMLVideoElement | HTMLAudioElement | null>(null)
  // Surfaced when the media source fails to load or play. Without this a failed
  // load is silent: play() rejects and the mirror looks dead with no clue why
  // (e.g. an unresolvable path in a packaged build).
  const [loadError, setLoadError] = useState<string | null>(null)

  const sendTransport = useBroadcastStore((s) => s.sendMediaTransport)
  const setMediaTransport = useBroadcastStore((s) => s.setMediaTransport)
  const transport = useBroadcastStore((s) => s.mediaTransport)

  // Track the true output position echoed back by the broadcast window. This
  // populates the store's mediaTransport, which the Program-preview scrubber
  // reads and which this monitor's drift correction below follows.
  useTauriEvent<MediaProgressPayload>(BROADCAST_EVENTS.mediaProgress, (p) => {
    // TEMP media-debug: only when play state flips or position jumps.
    const prev = useBroadcastStore.getState().mediaTransport
    if (
      !prev ||
      prev.playing !== p.playing ||
      Math.abs(p.position - prev.position) > 2
    ) {
      mediaDebug("FROM-OUTPUT", "echo", {
        playing: p.playing,
        position: Number(p.position.toFixed(2)),
        ended: p.ended,
      })
    }
    setMediaTransport({
      position: p.position,
      duration: p.duration,
      playing: p.playing,
      sentAt: p.sentAt,
    })
  })

  // TEMP media-debug
  useEffect(() => {
    mediaDebug("LIVE-DISPLAY", "mount", {
      filePath: media.filePath,
      mediaType: media.mediaType,
      onAir,
    })
    return () => mediaDebug("LIVE-DISPLAY", "unmount")
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const src = useMemo(() => safeFileSrc(media.filePath), [media.filePath])

  // The media element failed to load its source — the common cause of "the Play
  // button does nothing" in packaged builds (an unresolvable/unreadable path).
  // Report the offending path so the failure is diagnosable, not silent.
  const handleMediaError = useCallback(() => {
    const el = mediaRef.current
    const code = el && "error" in el ? el.error?.code : undefined
    mediaDebug("LIVE-DISPLAY", "media element error", { src, code }) // TEMP
    console.error(
      "[live-media] failed to load media",
      { filePath: media.filePath, src, code },
      el && "error" in el ? el.error : undefined
    )
    setLoadError(media.filePath)
  }, [media.filePath, src])

  // Full-length loops use the element's native loop attribute so the operator
  // monitor loops in lockstep with the audience output. Trimmed loops are still
  // handled manually in handleTime (return to trimStart at trimEnd).
  const loopNative = nativeLoopEnabled(media)

  // Start (or restart) the clip from its in-point and forward the matching
  // transport to the audience output. Shared by the auto-start-on-air effect so
  // the operator mirror and the output roll through one proven path.
  const playFromStart = useCallback(() => {
    const el = mediaRef.current
    if (!el) return
    // Play always restarts from the in-point, so it plays the clip again from
    // the beginning at the current configuration rather than resuming.
    const start = media.trimStart ?? 0
    try {
      el.currentTime = start
    } catch {
      /* not seekable yet */
    }
    sendTransport("seek", start)
    sendTransport("play")
    // The output window is the timing authority. This local mirror starts from
    // the output's confirmed progress echo in the effect below.
    setLoadError(null)
  }, [sendTransport, media.trimStart])

  // Auto-start playback when a clip reaches the live display. Sending a video or
  // audio item to air (double-click, Go Live, Take, remote) should roll it
  // immediately rather than holding on the first frame. Fires once per mounted
  // clip — the component is keyed by file path, so a newly presented clip
  // remounts and re-arms this — and needs the element ready (metadata loaded),
  // so it's invoked both from the onAir effect and once the source loads
  // (handleLoaded), whichever settles last.
  const autoStartedRef = useRef(false)
  const maybeAutoStart = useCallback(() => {
    if (media.mediaType === "image") return
    // TEMP media-debug
    mediaDebug("LIVE-DISPLAY", "maybeAutoStart", {
      onAir,
      alreadyStarted: autoStartedRef.current,
      readyState: mediaRef.current?.readyState ?? null,
    })
    if (!onAir || autoStartedRef.current) return
    const el = mediaRef.current
    if (!el || el.readyState < 1 /* HAVE_METADATA */) return
    autoStartedRef.current = true
    playFromStart()
  }, [onAir, media.mediaType, playFromStart])

  const handleLoaded = useCallback(() => {
    const el = mediaRef.current
    if (!el) return
    mediaDebug("LIVE-DISPLAY", "loadedmetadata", { readyState: el.readyState }) // TEMP
    setLoadError(null)
    if (media.trimStart) {
      try {
        el.currentTime = media.trimStart
      } catch {
        /* not seekable yet */
      }
    }
    maybeAutoStart()
  }, [media.trimStart, maybeAutoStart])

  const handleTime = useCallback(() => {
    const el = mediaRef.current
    if (!el) return
    if (media.trimEnd != null && el.currentTime >= media.trimEnd) {
      if (media.loop || media.endAction === "loop") {
        try {
          el.currentTime = media.trimStart ?? 0
        } catch {
          /* not seekable */
        }
      } else {
        el.pause()
      }
    }
  }, [media.trimEnd, media.trimStart, media.loop, media.endAction])

  // `loop` and an `endAction` of "loop" both make the clip repeat, so either
  // means "looping" for the toggle's lit state.
  const isLooping = media.loop === true || media.endAction === "loop"

  // Toggle looping on the live clip (and the audience output) without restarting
  // playback. Turning it off also clears an "endAction: loop", which would
  // otherwise keep the clip repeating regardless of the `loop` flag.
  const toggleLoop = useCallback(() => {
    useBroadcastStore.getState().updateLiveMediaPlayback(
      isLooping
        ? {
            loop: false,
            endAction: media.endAction === "loop" ? "hold" : media.endAction,
          }
        : { loop: true }
    )
  }, [isLooping, media.endAction])

  // Play/pause the audience output. The output is the clock: this only sends the
  // transport (pausing the mirror at once for feedback) and the mirror follows
  // the echo. A clip that has played to its out-point restarts from the
  // in-point (see resumePosition).
  const isPlaying = transport?.playing ?? false
  const togglePlayback = useCallback(() => {
    const el = mediaRef.current
    const out = useBroadcastStore.getState().mediaTransport
    mediaDebug("LIVE-DISPLAY", "Play/Pause pressed", { echo: out }) // TEMP
    if (out?.playing) {
      el?.pause()
      sendTransport("pause")
      return
    }
    const elDuration = el && Number.isFinite(el.duration) ? el.duration : 0
    const from = resumePosition(
      out?.position ?? el?.currentTime ?? 0,
      out?.duration || elDuration,
      media.trimStart,
      media.trimEnd
    )
    if (from != null) sendTransport("seek", from)
    sendTransport("play")
  }, [sendTransport, media.trimStart, media.trimEnd])

  // Sync button (here or in the Program preview): snap to the output now.
  useMonitorSync(() => {
    const el = mediaRef.current
    const out = useBroadcastStore.getState().mediaTransport
    if (el && out) snapMediaClock(el, out, Date.now())
  })

  const setElRef = useCallback((el: HTMLMediaElement | null) => {
    mediaRef.current = el
  }, [])

  // Roll the clip as soon as it's on air. Runs on mount and whenever it goes
  // live; if the source hasn't loaded its metadata yet, handleLoaded picks it up
  // once it does. The ref guard keeps it to a single start per mounted clip.
  useEffect(() => {
    maybeAutoStart()
  }, [maybeAutoStart])

  // Follow the true output position echoed back from the audience window. The
  // seek control lives in the Program preview now and drives the audience
  // directly; without this, a seek there would move the audience while this
  // mirror kept playing from where it was. The output is the timing authority:
  // start this mirror only after the output reports playing, then follow its
  // projected clock — rate-nudging small drift, seeking only on large jumps
  // (see followMediaClock).
  useEffect(() => {
    const el = mediaRef.current
    if (!el || transport == null) return
    followMediaClock(el, transport, Date.now())
    if (transport.playing) {
      if (el.paused) {
        mediaDebug("LIVE-DISPLAY", "follow: play()") // TEMP media-debug
        void el.play().catch((err: unknown) => {
          mediaDebug("LIVE-DISPLAY", "play() rejected", String(err)) // TEMP
          if (err instanceof DOMException && err.name === "AbortError") return
          console.error("[live-media] play() rejected", {
            filePath: media.filePath,
            err,
          })
          setLoadError(media.filePath)
        })
      }
    } else if (!el.paused) {
      el.pause()
    }
  }, [transport, media.filePath])

  // Going off-air stops playback: pause the booth element and forward a pause to
  // the audience output so its <video>/<audio> stops too. Without this, media
  // (and its audio) keeps running after the operator flips Live off.
  useEffect(() => {
    if (onAir) return
    const el = mediaRef.current
    if (el && !el.paused) el.pause()
    sendTransport("pause")
    // Re-arm so taking this same (still-mounted) clip back to air rolls it again
    // from the in-point rather than sitting frozen where it was paused.
    autoStartedRef.current = false
  }, [onAir, sendTransport])

  if (media.mediaType === "image") {
    return (
      <div className="relative flex size-full items-center justify-center overflow-hidden">
        <MediaFitBackdrop media={media} src={src} />
        {/* 16:9 output frame, letterboxed into the panel: the image fits inside
            this frame exactly as it does on the audience 1920×1080 canvas, so the
            operator sees the same crop instead of one cropped to the panel shape. */}
        <img
          src={src}
          alt=""
          className="relative aspect-video max-h-full max-w-full"
          style={mediaFitStyle(media)}
        />
      </div>
    )
  }

  const isVideo = media.mediaType === "video"

  return (
    <div className="relative flex size-full flex-col">
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden">
        {isVideo ? (
          <>
            <MediaFitBackdrop media={media} src={src} />
            {/* 16:9 output frame (see LiveMediaMonitor's image branch). */}
            <video
              ref={setElRef}
              src={src}
              muted
              loop={loopNative}
              playsInline
              className="relative aspect-video max-h-full max-w-full"
              style={mediaFitStyle(media)}
              onLoadedMetadata={handleLoaded}
              onTimeUpdate={handleTime}
              onError={handleMediaError}
            />
          </>
        ) : (
          <div className="flex flex-col items-center justify-center gap-3">
            <MusicIcon className="size-10 text-muted-foreground/50" />
            <audio
              ref={setElRef}
              src={src}
              muted
              loop={loopNative}
              onLoadedMetadata={handleLoaded}
              onTimeUpdate={handleTime}
              onError={handleMediaError}
            />
          </div>
        )}

        {loadError === media.filePath && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-sunken/70 px-4 text-center">
            <p className="text-xs font-medium text-destructive">
              {t("liveMedia.loadFailed")}
            </p>
            <p className="max-w-full truncate text-[0.625rem] text-foreground/60">
              {loadError}
            </p>
          </div>
        )}
      </div>

      <div className="absolute inset-x-0 bottom-0 flex items-center gap-2 bg-gradient-to-t from-sunken/80 to-transparent px-3 pt-6 pb-2">
        <button
          type="button"
          onClick={togglePlayback}
          disabled={!onAir}
          className="flex size-6 shrink-0 items-center justify-center rounded-full bg-foreground/90 text-primary-foreground transition-colors hover:bg-foreground disabled:opacity-50"
          title={isPlaying ? t("liveMedia.pause") : t("liveMedia.play")}
          aria-label={isPlaying ? t("liveMedia.pause") : t("liveMedia.play")}
        >
          {isPlaying ? (
            <PauseIcon className="size-3.5" />
          ) : (
            <PlayIcon className="size-3.5" />
          )}
        </button>
        <MonitorSyncButton disabled={!onAir} />
        <button
          type="button"
          onClick={toggleLoop}
          aria-pressed={isLooping}
          className={cn(
            "flex size-6 shrink-0 items-center justify-center rounded-full transition-colors",
            isLooping
              ? "bg-success text-primary-foreground hover:bg-success"
              : "bg-foreground/90 text-primary-foreground hover:bg-foreground"
          )}
          title={t("liveMedia.loop")}
        >
          <RepeatIcon className="size-3.5" />
        </button>
      </div>
    </div>
  )
}
