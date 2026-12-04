import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { cn } from "@/lib/utils"
import type { LiveWeb } from "@/stores/broadcast-store"
import { useBroadcastStore } from "@/stores"
import { useYouTubePlayer } from "@/hooks/use-youtube-player"
import { GlobeIcon, PauseIcon, PlayIcon, RadioIcon } from "lucide-react"
import {
  sortMarkers,
  findMarkerInDirection,
  relativeSeekTarget,
} from "@/lib/live-output/markers"
import { formatClock, isAtLiveEdge } from "@/lib/live-output/transport"
import { sampleYouTubeClock } from "@/lib/live-output/playback-sync"
import { usePreviewWebClockSource } from "@/hooks/use-preview-web-clock"
import { useTranslation } from "react-i18next"
import { getThumbnailUrl } from "@/lib/youtube"

/**
 * Program preview YouTube monitor — the operator's cueing player. Its player
 * stays muted unless the operator enables preview monitoring, so cue playback
 * never reaches air.
 *
 * Off air, its transport edits the staged cue; Go Live commits it.
 *
 * On air it starts with the take, alongside the Live display, and then stays a
 * free player: seeks, markers and pause affect only this preview, so the
 * operator can find the next spot while the audience keeps watching. Play here
 * (or Go Live) then jumps the Live display and output to this position without
 * reloading the video (see lib/live-output/web-cue). It never follows the
 * output — it's the reference the Live display's Sync aligns to.
 */
export function PreviewWebMonitor({
  web,
  monitorAudio,
}: {
  web: LiveWeb
  monitorAudio: boolean
}) {
  const { t } = useTranslation("panels")
  const updatePreviewWeb = useBroadcastStore((s) => s.updatePreviewWeb)
  const isYouTube = web.isYouTube && !!web.videoId
  const containerId = useMemo(
    () => `yt-preview-${web.videoId ?? "web"}`,
    [web.videoId]
  )
  const {
    state,
    loadVideo,
    getPlayer,
    pause,
    play,
    seekTo,
    toggleMute,
    togglePlay: toggleLocalPlay,
  } = useYouTubePlayer(containerId)
  const { currentTime, duration, isReady, isMuted } = state
  const [dragCurrent, setDragCurrent] = useState<number | null>(null)
  const position = dragCurrent ?? currentTime
  const isLive = web.isLive ?? false
  const isLiveWeb = useBroadcastStore(
    (s) => s.isLive && s.liveWeb?.videoId === web.videoId
  )
  const previewPending = useBroadcastStore((s) => s.previewPending)
  const markers = useMemo(() => sortMarkers(web.markers ?? []), [web.markers])

  useEffect(() => {
    if (isYouTube) void loadVideo(web.videoId!, false)
  }, [isYouTube, web.videoId, loadVideo])

  // Apply a staged offset once the player is ready. This also makes a newly
  // presented edited cue visibly match what Go Live will show.
  useEffect(() => {
    if (isReady && (web.startTime ?? 0) > 0) seekTo(web.startTime!)
  }, [isReady, web.startTime, seekTo])

  // Roll with the take, once: when this video is on air and this preview is
  // what was taken (not merely re-staged — `previewPending`). Pausing later
  // must not re-trigger it, hence the ref.
  const startedRef = useRef(false)
  useEffect(() => {
    if (!isLiveWeb) {
      startedRef.current = false
      return
    }
    if (!isYouTube || !isReady || previewPending || startedRef.current) return
    startedRef.current = true
    play()
  }, [isYouTube, isReady, isLiveWeb, previewPending, play])

  // A send-to-live (Play here, Go Live, Sync) that rolls air rolls this preview
  // too. Skips the cue present at mount, which belongs to an earlier take.
  const cueNonce = useBroadcastStore((s) => s.liveWebCue?.nonce ?? 0)
  const seenCueRef = useRef(cueNonce)
  useEffect(() => {
    if (cueNonce === seenCueRef.current) return
    seenCueRef.current = cueNonce
    const cue = useBroadcastStore.getState().liveWebCue
    if (!cue?.playing || !isReady || !isLiveWeb) return
    startedRef.current = true
    play()
  }, [cueNonce, isReady, isLiveWeb, play])

  // This player's clock, for sending to live. Uses the hook's settled position,
  // not the player's: right after a seek the player still reports the pre-seek
  // time (see lib/youtube-seek).
  const readClock = useCallback(() => {
    const player = getPlayer()
    if (!player) return null
    return sampleYouTubeClock(position, player.getPlayerState(), Date.now())
  }, [getPlayer, position])
  usePreviewWebClockSource(
    web.videoId,
    isYouTube && isReady && isLiveWeb,
    readClock
  )

  useEffect(() => {
    if (!isReady || isMuted === !monitorAudio) return
    toggleMute()
  }, [isReady, isMuted, monitorAudio, toggleMute])

  const commitSeek = useCallback(
    (time: number) => {
      seekTo(time)
      setDragCurrent(null)
      // Local only, on air too. The start offset is the portable cue config, so
      // it's what Go Live sends; staging it also lights up Go Live.
      updatePreviewWeb({ startTime: time })
    },
    [seekTo, updatePreviewWeb]
  )

  const togglePlay = useCallback(() => {
    if (!isLiveWeb) {
      toggleLocalPlay()
      return
    }
    // On air: pause is local (keep cueing while air plays on). Play sends this
    // position to the Live display and output, and rolls this preview with them.
    if (state.isPlaying) {
      pause()
      return
    }
    const clock = readClock()
    if (!clock) return
    useBroadcastStore.getState().cueLiveWeb({ ...clock, playing: true })
    play()
  }, [isLiveWeb, toggleLocalPlay, state.isPlaying, pause, play, readClock])

  const jumpRelative = useCallback(
    (direction: 1 | -1) => {
      const marker = findMarkerInDirection(markers, position, direction)
      commitSeek(marker?.time ?? relativeSeekTarget(position, direction))
    },
    [markers, position, commitSeek]
  )

  if (!isYouTube) {
    return (
      <iframe
        src={web.url}
        title={t("webPreview.frameTitle")}
        allow="autoplay; encrypted-media"
        className="size-full border-none"
      />
    )
  }

  const atLiveEdge = isAtLiveEdge(isLive, duration, position)
  return (
    <div className="relative size-full">
      <div className="pointer-events-none size-full">
        <div id={containerId} className="size-full" />
      </div>
      {/* Covers YouTube's big play button until the video rolls (and its
          replay button once it ends) — see lib/live-output/youtube-cover. */}
      {(!isReady || !state.hasStarted) && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-sunken">
          {isReady ? (
            // Off air the operator still needs to see what's cued.
            <img
              src={getThumbnailUrl(web.videoId!, "hq")}
              alt=""
              className="size-full object-contain"
            />
          ) : (
            <span className="text-[0.625rem] text-foreground/60">
              {t("webPreview.loading")}
            </span>
          )}
        </div>
      )}
      <div className="absolute bottom-2 left-2 flex items-center gap-1 rounded bg-sunken/60 px-1.5 py-0.5">
        <GlobeIcon className="size-2.5 text-foreground/70" />
        <span className="text-[0.5rem] text-foreground/70">
          {t("webPreview.youtube")}
        </span>
      </div>
      <div className="absolute inset-x-0 bottom-0 flex flex-col gap-1.5 bg-gradient-to-t from-sunken/80 to-transparent px-3 pt-6 pb-2">
        {(markers.length > 0 || isLive) && (
          <div className="flex flex-wrap items-center gap-1">
            {markers.map((marker) => (
              <button
                key={marker.id}
                type="button"
                onClick={() => commitSeek(marker.time)}
                className="rounded bg-foreground/15 px-1.5 py-0.5 text-[0.625rem] font-medium text-foreground transition-colors hover:bg-foreground/25"
                title={t("webPreview.cueForLive", {
                  time: formatClock(marker.time),
                })}
              >
                {marker.label}
              </button>
            ))}
            {isLive && (
              <button
                type="button"
                onClick={() => commitSeek(duration)}
                disabled={atLiveEdge || duration <= 0}
                className={cn(
                  "ml-auto flex items-center gap-1 rounded px-1.5 py-0.5 text-[0.625rem] font-semibold tracking-wide uppercase",
                  atLiveEdge
                    ? "bg-danger/25 text-danger-text"
                    : "bg-danger/80 text-foreground hover:bg-danger"
                )}
                title={t("webPreview.cueLiveEdge")}
              >
                <RadioIcon className="size-2.5" />
                {atLiveEdge ? t("webPreview.live") : t("webPreview.cueLive")}
              </button>
            )}
          </div>
        )}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={togglePlay}
            disabled={!isReady}
            className="flex size-5 shrink-0 items-center justify-center rounded-full bg-foreground/90 text-primary-foreground transition-colors hover:bg-foreground disabled:opacity-50"
            title={
              state.isPlaying ? t("webPreview.pause") : t("webPreview.play")
            }
          >
            {state.isPlaying ? (
              <PauseIcon className="size-3" />
            ) : (
              <PlayIcon className="size-3" />
            )}
          </button>
          <button
            type="button"
            onClick={() => jumpRelative(-1)}
            disabled={!isReady}
            className="text-[0.625rem] text-foreground/80 hover:text-foreground disabled:opacity-40"
            title={t("webPreview.previous")}
          >
            −
          </button>
          <input
            type="range"
            min={0}
            max={duration || 0}
            step={0.05}
            value={Math.min(position, duration || 0)}
            disabled={!isReady || duration <= 0}
            onChange={(event) => {
              const time = Number(event.target.value)
              setDragCurrent(time)
              // Scrub this preview live (it never moves air directly).
              seekTo(time, false)
            }}
            onPointerUp={(event) =>
              commitSeek(Number((event.target as HTMLInputElement).value))
            }
            onKeyUp={(event) =>
              commitSeek(Number((event.target as HTMLInputElement).value))
            }
            className="h-1 flex-1 cursor-pointer accent-success disabled:cursor-not-allowed disabled:opacity-50"
          />
          <button
            type="button"
            onClick={() => jumpRelative(1)}
            disabled={!isReady}
            className="text-[0.625rem] text-foreground/80 hover:text-foreground disabled:opacity-40"
            title={t("webPreview.next")}
          >
            +
          </button>
          <span className="shrink-0 text-[0.625rem] text-foreground/80 tabular-nums">
            {formatClock(position)} /{" "}
            {isLive ? t("webPreview.live") : formatClock(duration)}
          </span>
        </div>
      </div>
    </div>
  )
}
