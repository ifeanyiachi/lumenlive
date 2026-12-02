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
import {
  followYouTubeClock,
  snapYouTubeClock,
  YT_PLAYING,
} from "@/lib/live-output/playback-sync"
import { useMonitorSync } from "@/hooks/use-monitor-sync"
import { MonitorSyncButton } from "@/components/panels/monitor-sync-button"
import { useTranslation } from "react-i18next"
import { getThumbnailUrl } from "@/lib/youtube"

/**
 * Program preview YouTube monitor. Off air, its transport edits the staged cue
 * only; Go Live later commits that cue to the audience output. Its player stays
 * muted unless the operator enables preview monitoring, so cue playback never
 * reaches air.
 *
 * Once this same video is on air the preview becomes a mirror of the output
 * (it follows the output's clock echo), so its transport drives the output
 * instead: a seek or play/pause applied only locally was yanked straight back
 * by the follower on the next echo, which made the timeline look dead.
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
  const sendWeb = useBroadcastStore((s) => s.sendWebTransport)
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
  const webTransport = useBroadcastStore((s) => s.webTransport)
  const markers = useMemo(() => sortMarkers(web.markers ?? []), [web.markers])

  useEffect(() => {
    if (isYouTube) void loadVideo(web.videoId!, false)
  }, [isYouTube, web.videoId, loadVideo])

  // Apply a staged offset once the player is ready. This also makes a newly
  // presented edited cue visibly match what Go Live will show.
  useEffect(() => {
    if (isReady && (web.startTime ?? 0) > 0) seekTo(web.startTime!)
  }, [isReady, web.startTime, seekTo])

  // Go Live hands playback to the output window. Stop the off-air preview as
  // soon as it becomes live, then follow the output's confirmed play state and
  // projected position so the visible surfaces share one clock. Runs once per
  // echo only — never on this player's own position poll, which would compare a
  // fresh local time against an ageing echo and seek backwards every tick.
  const lastSeekAtRef = useRef(Number.NEGATIVE_INFINITY)
  useEffect(() => {
    if (!isYouTube || !isReady || !isLiveWeb) return
    const player = getPlayer()
    if (!player) return
    if (webTransport?.playing) {
      lastSeekAtRef.current = followYouTubeClock(
        player,
        webTransport,
        Date.now(),
        lastSeekAtRef.current
      )
      if (player.getPlayerState() !== YT_PLAYING) play()
    } else {
      pause()
    }
  }, [isYouTube, isReady, isLiveWeb, webTransport, getPlayer, pause, play])

  // Sync button (here or in the Live display): snap to the output now. Only
  // while this video is the one on air — otherwise the echo is another item's.
  useMonitorSync(() => {
    const player = getPlayer()
    const out = useBroadcastStore.getState().webTransport
    if (!player || !out || !isReady || !isLiveWeb) return
    lastSeekAtRef.current = snapYouTubeClock(player, out, Date.now())
  })

  useEffect(() => {
    if (!isReady || isMuted === !monitorAudio) return
    toggleMute()
  }, [isReady, isMuted, monitorAudio, toggleMute])

  const commitSeek = useCallback(
    (time: number) => {
      seekTo(time)
      setDragCurrent(null)
      if (isLiveWeb) {
        // On air: move the output. The local seek above shows it immediately;
        // stamping it as the follower's last seek keeps the cooldown from
        // snapping back to an echo sampled before the output moved.
        lastSeekAtRef.current = Date.now()
        sendWeb("seek", { position: time })
        return
      }
      // The start offset is the portable cue configuration used by the output's
      // YouTube layer, so it is the right representation of a preview seek.
      updatePreviewWeb({ startTime: time })
    },
    [isLiveWeb, seekTo, sendWeb, updatePreviewWeb]
  )

  const togglePlay = useCallback(() => {
    if (!isLiveWeb) {
      toggleLocalPlay()
      return
    }
    // On air the output owns play state; this mirror follows its echo.
    const playing = useBroadcastStore.getState().webTransport?.playing ?? false
    sendWeb(playing ? "pause" : "play")
  }, [isLiveWeb, toggleLocalPlay, sendWeb])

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
              // Off air, scrub the cue live. On air, only the release seeks —
              // the output would otherwise re-buffer on every drag step.
              if (!isLiveWeb) seekTo(time)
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
          {isLiveWeb && <MonitorSyncButton size="sm" disabled={!isReady} />}
          <span className="shrink-0 text-[0.625rem] text-foreground/80 tabular-nums">
            {formatClock(position)} /{" "}
            {isLive ? t("webPreview.live") : formatClock(duration)}
          </span>
        </div>
      </div>
    </div>
  )
}
