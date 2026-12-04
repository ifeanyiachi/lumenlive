import { useCallback, useEffect, useMemo, useRef } from "react"
import { useTranslation } from "react-i18next"
import { useBroadcastStore } from "@/stores"
import type { LiveWeb } from "@/stores/broadcast-store"
import { useYouTubePlayer } from "@/hooks/use-youtube-player"
import { snapYouTubeClock } from "@/lib/live-output/playback-sync"
import { readPreviewWebClock } from "@/services/preview-web-clock"
import { MonitorSyncButton } from "@/components/panels/monitor-sync-button"
import { GlobeIcon, PauseIcon, PlayIcon } from "lucide-react"

/**
 * Operator monitor for a live YouTube item — what the audience is watching.
 *
 * It drives itself: a take starts it (and the output) from the in-point, and
 * its Play/Pause act on it and the output at once. It deliberately doesn't wait
 * for the output to confirm — with no output window open (or one still loading)
 * that confirmation never came, and the monitor sat frozen.
 *
 * Cueing happens in Program preview; Play there (or Go Live) jumps this monitor
 * and the output to the preview's position via the store's `liveWebCue`. The
 * players are independent, so they can drift: Sync re-aligns this monitor and
 * the output to Program preview.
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
  const { isReady } = state

  useEffect(() => {
    if (isYouTube) void loadVideo(web.videoId!, false)
  }, [isYouTube, web.videoId, loadVideo])
  useEffect(() => {
    if (isReady && !state.isMuted) toggleMute()
  }, [isReady, state.isMuted, toggleMute])

  // Start once per take (this component remounts on every take): this monitor
  // and the output roll together from the in-point. The output window queues
  // the commands if its player is still loading.
  const startedRef = useRef(false)
  useEffect(() => {
    if (!onAir) {
      startedRef.current = false
      return
    }
    if (!isYouTube || !isReady || startedRef.current) return
    startedRef.current = true
    const from = web.startTime ?? 0
    seekTo(from)
    play()
    sendWeb("seek", { position: from })
    sendWeb("play")
  }, [isYouTube, onAir, isReady, web.startTime, seekTo, play, sendWeb])

  useEffect(() => {
    if (!onAir) {
      pause()
      sendWeb("pause")
    }
  }, [onAir, pause, sendWeb])

  // Jump on each new cue (Program preview Play, Go Live on this video, Sync).
  // Skips the cue present at mount, which belongs to an earlier take.
  const cueNonce = useBroadcastStore((s) => s.liveWebCue?.nonce ?? 0)
  const seenCueRef = useRef(cueNonce)
  useEffect(() => {
    if (cueNonce === seenCueRef.current) return
    seenCueRef.current = cueNonce
    const cue = useBroadcastStore.getState().liveWebCue
    const player = getPlayer()
    if (!cue || !player || !isReady) return
    snapYouTubeClock(player, cue, Date.now())
  }, [cueNonce, getPlayer, isReady])

  // Sync: bring this monitor and the output to Program preview's position and
  // play state. If the preview isn't showing this video, fall back to aligning
  // this monitor with the output's last reported position.
  const syncToPreview = useCallback(() => {
    const player = getPlayer()
    if (!player || !onAir || !isReady) return
    const target = readPreviewWebClock(web.videoId)
    if (target) {
      useBroadcastStore.getState().cueLiveWeb(target)
      return
    }
    const out = useBroadcastStore.getState().webTransport
    if (out) snapYouTubeClock(player, out, Date.now())
  }, [getPlayer, onAir, isReady, web.videoId])

  const togglePlay = useCallback(() => {
    if (state.isPlaying) {
      pause()
      sendWeb("pause")
    } else {
      play()
      sendWeb("play")
    }
  }, [state.isPlaying, pause, play, sendWeb])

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
      {(!isReady || !state.hasStarted) && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-sunken">
          {!isReady && (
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
        onClick={syncToPreview}
        disabled={!isReady || !onAir}
        className="absolute right-12 bottom-3.5 z-20"
      />
      <button
        type="button"
        onClick={togglePlay}
        disabled={!isReady}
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
