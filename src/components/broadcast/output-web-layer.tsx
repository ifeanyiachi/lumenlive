// Embedded YouTube layer for a broadcast output window.
//
// YouTube can't be composited onto the output canvas (it's a sandboxed iframe),
// so it renders as a DOM layer over the canvas *inside the output window* — no
// separate always-on-top overlay window (which showed up as a stray "popout"
// when the output shared the operator's screen). This hosts the YouTube IFrame
// Player API so the control window can drive play/pause/seek/mute and receive
// live position echoes, exactly as the old web-overlay window did — the config
// now arrives over `broadcast:web-content` instead of the window URL hash.
//
// React owns only the stable host <div>; the player element is created/destroyed
// imperatively inside it so React reconciliation never collides with the DOM the
// YouTube API mutates.

import { useCallback, useEffect, useRef, useState } from "react"
import type { WebContentPayload } from "@/types/broadcast"
import {
  listenOutputEvent,
  BROADCAST_EVENTS,
  emitWebProgress,
} from "@/services/broadcast-content-gateway"
import { CONTENT_COLORS } from "@/lib/content-colors"
import { OUTPUT_ID } from "@/components/broadcast-output/runtime"
import { nextYouTubeStarted } from "@/lib/live-output/youtube-cover"

/* eslint-disable @typescript-eslint/no-explicit-any */

// Load the YouTube IFrame API once per window, resolving when it's ready. The
// output window has a single consumer (this component), so the global
// `onYouTubeIframeAPIReady` hook is safe to own here.
function loadYouTubeApi(): Promise<void> {
  return new Promise((resolve) => {
    if ((window as any).YT?.Player) {
      resolve()
      return
    }
    const alreadyLoading = document.querySelector(
      'script[src="https://www.youtube.com/iframe_api"]'
    )
    if (alreadyLoading) {
      // The script is mid-load from an earlier mount; poll until YT is ready
      // rather than clobbering the pending `onYouTubeIframeAPIReady`.
      const timer = setInterval(() => {
        if ((window as any).YT?.Player) {
          clearInterval(timer)
          resolve()
        }
      }, 50)
      return
    }
    ;(window as any).onYouTubeIframeAPIReady = () => resolve()
    const script = document.createElement("script")
    script.src = "https://www.youtube.com/iframe_api"
    document.head.appendChild(script)
  })
}

export function OutputWebLayer() {
  const [content, setContent] = useState<WebContentPayload | null>(null)
  const [covered, setCovered] = useState(false)
  // Hides YouTube's own big play / replay button until the video rolls (see
  // lib/live-output/youtube-cover).
  const [started, setStarted] = useState(false)
  // Set only once the player fires onReady. The YT.Player object exists as soon
  // as it's constructed, but its playVideo/seekTo methods are only attached when
  // the iframe is ready — a command sent before then threw (swallowed below), so
  // the Go Live start request was silently lost and the operator had to press
  // play by hand. Commands that arrive before ready are queued instead.
  const playerRef = useRef<any>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  const endHandledRef = useRef(false)
  const pendingTransportRef = useRef<
    Array<{
      action: "play" | "pause" | "seek" | "mute" | "jumpLive"
      position?: number
      muted?: boolean
    }>
  >([])
  // Latest content for handlers that fire outside the mount effect (transport,
  // progress echo) without re-binding their listeners each present. Written in
  // an effect (not during render) — the handlers read it later, after commit.
  const contentRef = useRef<WebContentPayload | null>(null)
  useEffect(() => {
    contentRef.current = content
  })

  const emitProgress = useCallback(() => {
    // Only the primary output echoes its position (matching the media path in
    // useMediaPlayback). Every output hosts its own independently-buffering
    // player, so letting each echo made the operator monitors chase whichever
    // output's clock arrived last.
    if (OUTPUT_ID !== "main") return
    const player = playerRef.current
    const cfg = contentRef.current
    if (!player || !cfg || typeof player.getCurrentTime !== "function") return
    try {
      const duration = Number(player.getDuration()) || 0
      const state = player.getPlayerState() // 1 = playing
      emitWebProgress({
        position: Number(player.getCurrentTime()) || 0,
        duration,
        playing: state === 1,
        isLive: cfg.isLive,
        liveEdge: cfg.isLive ? duration : 0,
        sentAt: Date.now(),
      })
    } catch {
      // player may be mid-navigation
    }
  }, [])

  // Content channel: the control window tells us which video to host (or `null`
  // to tear down).
  useEffect(() => {
    const unlisten = listenOutputEvent(BROADCAST_EVENTS.webContent, (event) => {
      // Detach the outgoing player now, not in the mount effect's cleanup: a
      // transport command that lands between this event and React committing
      // the new content must queue for the new player, not drive the old one.
      // Commands queued for the previous video are dropped for the same reason.
      playerRef.current = null
      pendingTransportRef.current = []
      setStarted(false)
      setContent(event.payload)
    })
    return () => {
      void unlisten.then((fn) => fn())
    }
  }, [])

  // The YouTube iframe is a DOM layer above the canvas, so it must yield when
  // the canvas is showing Clear, Black, or the holding logo. Hiding the host
  // preserves the iframe and its playback position; unmounting it would restart
  // the video when the audience display is revealed again.
  useEffect(() => {
    const unlisten = listenOutputEvent(
      BROADCAST_EVENTS.outputVisibility,
      (event) => {
        const { blackout, clear, logo } = event.payload
        setCovered(blackout || clear || logo)
      }
    )
    return () => {
      void unlisten.then((fn) => fn())
    }
  }, [])

  // Transport channel: play/pause/seek/jumpLive/mute from the control window.
  useEffect(() => {
    const unlisten = listenOutputEvent(
      BROADCAST_EVENTS.webTransport,
      (event) => {
        const player = playerRef.current
        if (!player) {
          pendingTransportRef.current.push(event.payload)
          return
        }
        const { action, position, muted } = event.payload
        try {
          switch (action) {
            case "play":
              endHandledRef.current = false
              player.playVideo()
              break
            case "pause":
              player.pauseVideo()
              break
            case "seek":
              if (position != null) {
                endHandledRef.current = false
                player.seekTo(position, true)
              }
              break
            case "jumpLive":
              if (typeof player.getDuration === "function") {
                player.seekTo(player.getDuration(), true)
                player.playVideo()
              }
              break
            case "mute":
              if (muted) player.mute()
              else player.unMute()
              break
          }
        } catch {
          // player may be mid-navigation
        }
        emitProgress()
      }
    )
    return () => {
      void unlisten.then((fn) => fn())
    }
  }, [emitProgress])

  // Audience mute rides the shared `broadcast:mute` event (same one that mutes
  // canvas media), so the embedded player follows the live mute toggle.
  useEffect(() => {
    const unlisten = listenOutputEvent(BROADCAST_EVENTS.mute, (event) => {
      const player = playerRef.current
      if (!player) {
        pendingTransportRef.current.push({
          action: "mute",
          muted: event.payload.muted,
        })
        return
      }
      try {
        if (event.payload.muted) player.mute()
        else player.unMute()
      } catch {
        // player may be mid-navigation
      }
    })
    return () => {
      void unlisten.then((fn) => fn())
    }
  }, [])

  // Mount / replace / tear down the player whenever the presented content
  // changes. `content` is a fresh object each present (nonce-bumped upstream),
  // so this re-runs and replays from the top on every re-present.
  useEffect(() => {
    const cfg = content
    if (!cfg || !cfg.videoId) return
    const host = hostRef.current
    if (!host) return

    let cancelled = false
    let instance: any = null
    endHandledRef.current = false
    // Hand the YouTube API a fresh element it fully owns; React never touches it.
    host.replaceChildren()
    const target = document.createElement("div")
    target.style.width = "100%"
    target.style.height = "100%"
    host.appendChild(target)

    void loadYouTubeApi().then(() => {
      if (cancelled) return
      instance = new (window as any).YT.Player(target, {
        videoId: cfg.videoId,
        width: "100%",
        height: "100%",
        playerVars: {
          // The control window sends one coordinated play command after the
          // live output is ready. Do not let this iframe start on its own.
          autoplay: 0,
          controls: 0,
          rel: 0,
          modestbranding: 1,
          fs: 0,
          enablejsapi: 1,
          playsinline: 1,
          origin: window.location.origin,
          mute: cfg.muted ? 1 : 0,
          start: cfg.start > 0 ? Math.floor(cfg.start) : undefined,
        },
        events: {
          onReady: () => {
            if (cancelled) return
            const player = instance
            playerRef.current = player
            if (cfg.muted) player.mute()
            if (cfg.start > 0) {
              // `start` playerVar covers VOD; seekTo also handles live DVR.
              try {
                player.seekTo(cfg.start, true)
              } catch {
                /* DVR may be disabled */
              }
            }
            // Stay cued until Go Live sends the play command through the
            // transport channel after
            // the operator monitor is ready. Keeping this player cued here is
            // what prevents the external output from starting early.
            const pending = pendingTransportRef.current.splice(0)
            for (const command of pending) {
              if (command.action === "seek" && command.position != null) {
                player.seekTo(command.position, true)
              } else if (command.action === "play") {
                player.playVideo()
              } else if (command.action === "pause") {
                player.pauseVideo()
              } else if (command.action === "jumpLive") {
                player.seekTo(player.getDuration(), true)
                player.playVideo()
              } else if (command.action === "mute") {
                if (command.muted) player.mute()
                else player.unMute()
              }
            }
            emitProgress()
          },
          onStateChange: (event: { data: number }) => {
            setStarted((prev) => nextYouTubeStarted(prev, event.data))
            emitProgress()
          },
        },
      })
    })

    // Position echo + VOD out-point enforcement.
    const interval = setInterval(() => {
      emitProgress()
      const player = playerRef.current
      if (cfg.isLive || cfg.end <= 0 || endHandledRef.current) return
      if (player?.getCurrentTime) {
        try {
          if (player.getCurrentTime() >= cfg.end) {
            endHandledRef.current = true
            player.pauseVideo()
          }
        } catch {
          /* ignore */
        }
      }
    }, 250)

    return () => {
      cancelled = true
      clearInterval(interval)
      if (instance?.destroy) {
        try {
          instance.destroy()
        } catch {
          /* already gone */
        }
      }
      if (playerRef.current === instance) playerRef.current = null
    }
  }, [content, emitProgress])

  if (!content || !content.videoId) return null
  const visibility = covered ? "hidden" : "visible"
  return (
    <>
      <div
        ref={hostRef}
        style={{
          position: "fixed",
          inset: 0,
          background: CONTENT_COLORS.black,
          zIndex: 1,
          visibility,
        }}
      />
      {/* A sibling, not a child: the host's children belong to the YouTube API. */}
      {!started && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: CONTENT_COLORS.black,
            zIndex: 1,
            visibility,
          }}
        />
      )}
    </>
  )
}
