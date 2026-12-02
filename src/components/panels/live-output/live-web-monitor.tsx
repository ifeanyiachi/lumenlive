import { useCallback, useEffect, useMemo, useRef } from "react"
import { useTranslation } from "react-i18next"
import { useBroadcastStore } from "@/stores"
import type { LiveWeb } from "@/stores/broadcast-store"
import { useYouTubePlayer } from "@/hooks/use-youtube-player"
import {
  followYouTubeClock,
  snapYouTubeClock,
  YT_PLAYING,
} from "@/lib/live-output/playback-sync"
import { useMonitorSync } from "@/hooks/use-monitor-sync"
import { MonitorSyncButton } from "@/components/panels/monitor-sync-button"
import { GlobeIcon, PauseIcon, PlayIcon } from "lucide-react"

/**
 * Audience monitor for a live YouTube item. Cueing (seeks, markers, and video
 * edits) is done in Program preview; this display retains play/pause only.
 */
export function LiveWebMonitor({
  web,
  src,
  onAir,
}: {
  web: LiveWeb
  src: string
  onAir: boolean
}) {
  const { t } = useTranslation("panels")
  const sendWeb = useBroadcastStore((s) => s.sendWebTransport)
  const isYouTube = web.isYouTube && !!web.videoId
  const containerId = useMemo(
    () => `yt-live-${web.videoId ?? "web"}`,
    [web.videoId]
  )
  const { state, loadVideo, getPlayer, play, pause, seekTo, toggleMute } =
    useYouTubePlayer(containerId)
  const webTransport = useBroadcastStore((s) => s.webTransport)
  const startRequestedRef = useRef<string | null>(null)

  useEffect(() => {
    if (isYouTube) void loadVideo(web.videoId!, false)
  }, [isYouTube, web.videoId, loadVideo])
  useEffect(() => {
    if (state.isReady && (web.startTime ?? 0) > 0) seekTo(web.startTime!)
  }, [state.isReady, web.startTime, seekTo])
  useEffect(() => {
    if (state.isReady && !state.isMuted) toggleMute()
  }, [state.isReady, state.isMuted, toggleMute])

  // One start request drives every output. The output window queues this
  // request if its YouTube iframe is still loading, so a slow external monitor
  // cannot miss the play command.
  useEffect(() => {
    if (!isYouTube || !onAir || !state.isReady) {
      if (!onAir) startRequestedRef.current = null
      return
    }
    if (startRequestedRef.current === web.videoId) return
    startRequestedRef.current = web.videoId!
    // Cue this mirror on the in-point but don't roll it: the output window is
    // usually still rebuilding its iframe, so starting here too ran this panel
    // seconds ahead of air. It rolls on the output's first playing echo below.
    seekTo(web.startTime ?? 0)
    sendWeb("seek", { position: web.startTime ?? 0 })
    sendWeb("play")
  }, [
    isYouTube,
    onAir,
    state.isReady,
    web.videoId,
    web.startTime,
    seekTo,
    sendWeb,
  ])

  // Start this operator mirror only after the external output confirms that it
  // is playing, then keep it aligned to the output's projected position. Runs
  // once per echo — not on this player's own 250ms position poll, which would
  // compare a fresh local time against an ageing echo and seek backwards.
  const lastSeekAtRef = useRef(Number.NEGATIVE_INFINITY)
  useEffect(() => {
    if (!isYouTube || !onAir || !state.isReady || !webTransport) return
    const player = getPlayer()
    if (!player) return
    if (webTransport.playing) {
      // The first playing echo acknowledges the start request above. From this
      // point onward the output is authoritative for drift correction.
      startRequestedRef.current = null
      lastSeekAtRef.current = followYouTubeClock(
        player,
        webTransport,
        Date.now(),
        lastSeekAtRef.current
      )
      if (player.getPlayerState() !== YT_PLAYING) play()
    } else {
      // Do not let the stale paused echo generated while the output iframe is
      // being recreated undo the start request.
      if (startRequestedRef.current === web.videoId) return
      pause()
    }
  }, [
    isYouTube,
    onAir,
    state.isReady,
    webTransport,
    web.videoId,
    getPlayer,
    pause,
    play,
  ])
  useEffect(() => {
    if (!onAir) {
      pause()
      sendWeb("pause")
    }
  }, [onAir, pause, sendWeb])

  // Sync button (here or in the Program preview): snap to the output now. The
  // returned seek time feeds the follower's cooldown so it doesn't chase the
  // re-buffer this seek causes.
  useMonitorSync(() => {
    const player = getPlayer()
    const out = useBroadcastStore.getState().webTransport
    if (!player || !out || !onAir || !state.isReady) return
    lastSeekAtRef.current = snapYouTubeClock(player, out, Date.now())
  })

  const togglePlay = useCallback(() => {
    if (state.isPlaying) {
      startRequestedRef.current = null
      pause()
      sendWeb("pause")
    } else {
      // Only the output is told to play; this mirror rolls on its playing echo
      // so it can't run ahead of air.
      startRequestedRef.current = web.videoId ?? null
      sendWeb("play")
    }
  }, [state.isPlaying, web.videoId, pause, sendWeb])

  if (!isYouTube)
    return (
      <iframe
        src={src}
        title={t("liveWeb.outputTitle")}
        allow="autoplay; encrypted-media"
        className="size-full border-none"
        style={{ pointerEvents: "none" }}
      />
    )

  return (
    <div className="relative size-full">
      <div className="pointer-events-none size-full">
        <div id={containerId} className="size-full" />
      </div>
      {/* Covers YouTube's big play button until the video rolls (and its
          replay button once it ends) — see lib/live-output/youtube-cover. */}
      {(!state.isReady || !state.hasStarted) && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-sunken">
          {!state.isReady && (
            <span className="text-[0.625rem] text-foreground/60">
              {t("liveWeb.loadingPlayer")}
            </span>
          )}
        </div>
      )}
      <div className="absolute bottom-2 left-2 flex items-center gap-1 rounded bg-sunken/60 px-1.5 py-0.5">
        <GlobeIcon className="size-2.5 text-foreground/70" />
        <span className="text-[0.5rem] text-foreground/70">
          {t("liveWeb.youtube")}
        </span>
      </div>
      <MonitorSyncButton
        disabled={!state.isReady || !onAir}
        className="absolute right-12 bottom-3.5 z-20"
      />
      <button
        type="button"
        onClick={togglePlay}
        disabled={!state.isReady}
        className="absolute right-3 bottom-3 z-20 flex size-7 items-center justify-center rounded-full bg-foreground/90 text-primary-foreground transition-colors hover:bg-foreground disabled:opacity-50"
        title={state.isPlaying ? t("liveWeb.pause") : t("liveWeb.play")}
      >
        {state.isPlaying ? (
          <PauseIcon className="size-4" />
        ) : (
          <PlayIcon className="size-4" />
        )}
      </button>
    </div>
  )
}
