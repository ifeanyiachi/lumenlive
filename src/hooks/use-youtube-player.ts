import { useEffect, useRef, useCallback, useState } from "react"
import { nextYouTubeStarted } from "@/lib/live-output/youtube-cover"
import { settleSeekPosition, type PendingSeek } from "@/lib/youtube-seek"

declare global {
  interface Window {
    YT: typeof YT
    onYouTubeIframeAPIReady: (() => void) | undefined
  }
}

// A namespace is the idiomatic way to declare an ambient third-party global
// (the YouTube IFrame API) that merges types and values (YT.Player, YT.PlayerState).
// eslint-disable-next-line @typescript-eslint/no-namespace
declare namespace YT {
  const PlayerState: {
    UNSTARTED: -1
    ENDED: 0
    PLAYING: 1
    PAUSED: 2
    BUFFERING: 3
    CUED: 5
  }

  class Player {
    constructor(
      elementId: string | HTMLElement,
      options: {
        videoId?: string
        width?: number | string
        height?: number | string
        playerVars?: Record<string, string | number>
        events?: {
          onReady?: (event: { target: Player }) => void
          onStateChange?: (event: { data: number; target: Player }) => void
          onError?: (event: { data: number }) => void
        }
      }
    )
    playVideo(): void
    pauseVideo(): void
    seekTo(seconds: number, allowSeekAhead?: boolean): void
    setVolume(volume: number): void
    getVolume(): number
    mute(): void
    unMute(): void
    isMuted(): boolean
    getCurrentTime(): number
    getDuration(): number
    getPlayerState(): number
    loadVideoById(videoId: string, startSeconds?: number): void
    cueVideoById(videoId: string, startSeconds?: number): void
    destroy(): void
    getVideoData(): { title: string; video_id: string }
  }
}

let apiLoaded = false
let apiLoading = false
const apiReadyCallbacks: (() => void)[] = []

function loadYouTubeApi(): Promise<void> {
  if (apiLoaded) return Promise.resolve()
  return new Promise((resolve) => {
    if (apiLoading) {
      apiReadyCallbacks.push(resolve)
      return
    }
    apiLoading = true
    apiReadyCallbacks.push(resolve)

    const prev = window.onYouTubeIframeAPIReady
    window.onYouTubeIframeAPIReady = () => {
      apiLoaded = true
      apiLoading = false
      prev?.()
      for (const cb of apiReadyCallbacks) cb()
      apiReadyCallbacks.length = 0
    }

    const script = document.createElement("script")
    script.src = "https://www.youtube.com/iframe_api"
    document.head.appendChild(script)
  })
}

export interface YouTubePlayerState {
  isPlaying: boolean
  currentTime: number
  duration: number
  volume: number
  isMuted: boolean
  videoTitle: string
  isReady: boolean
  isLoading: boolean
  /**
   * The video has played since it was loaded (and hasn't ended). Until then the
   * embed shows YouTube's big play button, so surfaces cover it (see
   * `lib/live-output/youtube-cover`).
   */
  hasStarted: boolean
}

export function useYouTubePlayer(containerId: string) {
  const playerRef = useRef<YT.Player | null>(null)
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const pendingSeekRef = useRef<PendingSeek | null>(null)
  const [state, setState] = useState<YouTubePlayerState>({
    isPlaying: false,
    currentTime: 0,
    duration: 0,
    volume: 100,
    isMuted: false,
    videoTitle: "",
    isReady: false,
    isLoading: false,
    hasStarted: false,
  })

  const startPolling = useCallback(() => {
    if (intervalRef.current) return
    intervalRef.current = setInterval(() => {
      const p = playerRef.current
      if (!p) return
      try {
        // Hold a just-issued seek's target until the player's cached time
        // catches up, or the playhead snaps back to the pre-seek position.
        const settled = settleSeekPosition(
          p.getCurrentTime(),
          pendingSeekRef.current,
          Date.now()
        )
        pendingSeekRef.current = settled.pending
        const duration = p.getDuration()
        const isPlaying = p.getPlayerState() === 1
        // Returning `prev` bails out of the render: a paused or idle player
        // would otherwise re-render every consumer 4×/s for the whole session.
        setState((prev) =>
          prev.currentTime === settled.time &&
          prev.duration === duration &&
          prev.isPlaying === isPlaying
            ? prev
            : { ...prev, currentTime: settled.time, duration, isPlaying }
        )
      } catch {
        // player may be destroyed
      }
    }, 250)
  }, [])

  const stopPolling = useCallback(() => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current)
      intervalRef.current = null
    }
  }, [])

  const loadVideo = useCallback(
    async (videoId: string, autoplay = false) => {
      setState((prev) => ({ ...prev, isLoading: true, hasStarted: false }))
      await loadYouTubeApi()

      if (playerRef.current) {
        playerRef.current.destroy()
        playerRef.current = null
        stopPolling()
      }
      pendingSeekRef.current = null

      const el = document.getElementById(containerId)
      if (!el) return

      playerRef.current = new YT.Player(containerId, {
        videoId,
        width: "100%",
        height: "100%",
        playerVars: {
          rel: 0,
          modestbranding: 1,
          fs: 0,
          enablejsapi: 1,
          origin: window.location.origin,
          autoplay: autoplay ? 1 : 0,
          controls: 0,
          playsinline: 1,
        },
        events: {
          onReady: (e) => {
            const p = e.target
            const data = p.getVideoData()
            setState((prev) => ({
              ...prev,
              isReady: true,
              isLoading: false,
              duration: p.getDuration(),
              volume: p.getVolume(),
              isMuted: p.isMuted(),
              videoTitle: data?.title ?? "",
            }))
            startPolling()
          },
          onStateChange: (e) => {
            const playing = e.data === 1
            setState((prev) => ({
              ...prev,
              isPlaying: playing,
              hasStarted: nextYouTubeStarted(prev.hasStarted, e.data),
            }))
          },
          onError: () => {
            setState((prev) => ({ ...prev, isLoading: false }))
          },
        },
      })
    },
    [containerId, startPolling, stopPolling]
  )

  // Direct handle for callers that must read the player's live position at the
  // moment of a decision (output clock-following) rather than the 250ms-polled
  // `state.currentTime`, which would also re-run their effects on every poll.
  const getPlayer = useCallback(() => playerRef.current, [])
  const play = useCallback(() => playerRef.current?.playVideo(), [])
  const pause = useCallback(() => playerRef.current?.pauseVideo(), [])
  const togglePlay = useCallback(() => {
    const p = playerRef.current
    if (!p) return
    if (p.getPlayerState() === 1) p.pauseVideo()
    else p.playVideo()
  }, [])
  // `allowSeekAhead` false while dragging a scrubber (seek within what's
  // buffered, no new server request per step), true on release — YouTube's
  // recommended pattern. The reported position jumps to the target at once.
  const seekTo = useCallback((seconds: number, allowSeekAhead = true) => {
    const p = playerRef.current
    if (!p) return
    p.seekTo(seconds, allowSeekAhead)
    pendingSeekRef.current = { target: seconds, at: Date.now() }
    setState((prev) => ({ ...prev, currentTime: seconds }))
  }, [])
  const setVolume = useCallback((vol: number) => {
    playerRef.current?.setVolume(vol)
    setState((prev) => ({ ...prev, volume: vol }))
  }, [])
  const toggleMute = useCallback(() => {
    const p = playerRef.current
    if (!p) return
    if (p.isMuted()) {
      p.unMute()
      setState((prev) => ({ ...prev, isMuted: false }))
    } else {
      p.mute()
      setState((prev) => ({ ...prev, isMuted: true }))
    }
  }, [])

  useEffect(() => {
    return () => {
      stopPolling()
      playerRef.current?.destroy()
      playerRef.current = null
    }
  }, [stopPolling])

  return {
    state,
    loadVideo,
    getPlayer,
    play,
    pause,
    togglePlay,
    seekTo,
    setVolume,
    toggleMute,
  }
}
