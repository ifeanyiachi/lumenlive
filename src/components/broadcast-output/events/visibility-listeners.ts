/**
 * Visibility + backdrop listeners: stage-display data, mute, live-output
 * visibility (Black / Clear / Logo), and the central base/master theme. The base
 * theme drives the `baseVideo` render-loop reason when its background animates.
 * Moved verbatim from the output-window effect.
 */

import { ensureVideo, slideVideoSources } from "@/lib/slide-renderer/videos"
import { refreshVideoPlayback } from "../video-playback"
import { safeFileSrc } from "@/lib/media/safe-file-src"
import {
  preloadImage,
  slideBackgroundReady,
  ASSET_REVEAL_FALLBACK_MS,
} from "@/lib/broadcast-output/asset-cache"
import {
  listenOutputEvent,
  BROADCAST_EVENTS,
} from "@/services/broadcast-content-gateway"
import type { RenderLoop } from "@/lib/broadcast-output/render-loop"
import { OUTPUT_MODE, type OutputRuntime } from "../runtime"
import { disposeSubscriptions, type EventDisposer } from "./registrar"

export function registerVisibilityListeners(
  rt: OutputRuntime,
  renderLoop: RenderLoop
): EventDisposer {
  const unlistenStage = listenOutputEvent(
    BROADCAST_EVENTS.stageUpdate,
    (event) => {
      rt.stageDataRef.current = event.payload
      rt.logDebug("Received broadcast:stage-update")
      if (OUTPUT_MODE === "stage") {
        rt.draw()
        rt.pushNdiBurst()
      }
    }
  )

  const unlistenMute = listenOutputEvent(BROADCAST_EVENTS.mute, (event) => {
    rt.broadcastMutedRef.current = event.payload.muted
    if (rt.videoRef.current) {
      rt.videoRef.current.muted = event.payload.muted
    }
    if (rt.audioRef.current) {
      rt.audioRef.current.muted = event.payload.muted
    }
    rt.logDebug("Received broadcast:mute", { muted: event.payload.muted })
  })

  // Live-output visibility (Black / Clear / Logo). Stash into refs and repaint;
  // push a short NDI burst so the feed reflects the change even when idle. The
  // logo image is loaded lazily and only when its path changes.
  const unlistenVisibility = listenOutputEvent(
    BROADCAST_EVENTS.outputVisibility,
    (event) => {
      rt.blackoutRef.current = event.payload.blackout
      rt.clearForegroundRef.current = event.payload.clear
      rt.showLogoRef.current = event.payload.logo
      const path = event.payload.logoImagePath
      if (path !== rt.logoPathRef.current) {
        rt.logoPathRef.current = path
        rt.logoImgRef.current = null
        if (path) {
          const img = new Image()
          // Load CORS-clean so the logo doesn't taint the canvas. The projector
          // displays a tainted canvas fine, but NDI reads it back via
          // getImageData, which throws on a tainted canvas — silently dropping
          // the frame (logo shows on the projector but not on NDI). Tauri's
          // asset protocol serves the CORS headers this needs.
          img.crossOrigin = "anonymous"
          img.onload = () => {
            // Ignore a stale load if the path changed again meanwhile.
            if (rt.logoPathRef.current !== path) return
            rt.logoImgRef.current = img
            rt.drawRef.current()
            rt.pushNdiBurst()
          }
          img.src = safeFileSrc(path)
        }
      }
      // Black/Logo/Clear change which videos can be seen: hold the hidden ones
      // paused, resume the rest where they stopped.
      refreshVideoPlayback(rt)
      rt.logDebug("Received broadcast:output-visibility", event.payload)
      rt.drawRef.current()
      rt.pushNdiBurst()
    }
  )

  // Central base/master theme — the backdrop for Clear and transparent content.
  // It's only visible behind Clear / transparent content, but the old path swapped
  // `baseThemeRef` and drew immediately, so an image/video base background painted
  // its black placeholder until the asset decoded (a flash on production, where
  // assets stream over the asset protocol). Instead, hold the OUTGOING base theme
  // until the incoming background can paint, then swap atomically. `seq` fences
  // stale async loads (a newer base-theme wins); `applied` keeps the swap
  // idempotent across the ready/onerror/fallback races.
  let baseThemeSeq = 0
  const unlistenBaseTheme = listenOutputEvent(
    BROADCAST_EVENTS.baseTheme,
    (event) => {
      const theme = event.payload.theme
      const baseBg = theme.background
      const baseVideos = slideVideoSources(theme)
      const seq = ++baseThemeSeq
      let applied = false

      // Warm the theme's image assets. Any redraw these preloads trigger paints
      // the CURRENT (not-yet-swapped) base theme, so they never flash the new
      // theme's black background placeholder.
      rt.preloadBaseThemeImages(theme)

      const apply = () => {
        if (applied || seq !== baseThemeSeq) return
        applied = true
        rt.baseThemeRef.current = theme
        // Only now, with the new backdrop showing, stop the old one's videos (any
        // the slide/overlays still use keep playing).
        refreshVideoPlayback(rt)
        // A video or procedural animated base background needs a per-frame redraw
        // (draw-only — it never pushes NDI on its own); static backgrounds
        // (solid/gradient/image) don't.
        renderLoop.deactivate("baseVideo")
        if (baseVideos.length > 0 || baseBg.type === "animated") {
          renderLoop.activate("baseVideo", { push: false })
        }
        rt.logDebug("Received broadcast:base-theme", { themeId: theme.id })
        rt.drawRef.current()
        rt.pushNdiBurst()
      }

      // The base backdrop renders through `renderSlide` (RF3a), which draws video
      // (background and elements) from the LIVE video cache — not the image cache.
      // So load and play the backdrop's videos into that cache, then swap once the
      // background video can paint. Videos the previous backdrop already played
      // continue; ones only it used are paused at the swap (see `apply`).
      const cache = rt.videoCacheRef.current
      const usage = rt.videoUsageRef.current
      const previous = usage.set(
        "base",
        baseVideos.map((s) => s.url)
      )
      const bgVideoUrl = baseBg.type === "video" ? baseBg.videoUrl : undefined
      for (const src of baseVideos) {
        const isBg = src.url === bgVideoUrl
        ensureVideo(cache, src, {
          restart: !previous.has(src.url),
          crossOrigin: true,
          // The backdrop is often covered (by an opaque slide, Black, …); its
          // videos then load but wait paused until it shows.
          shouldPlay: () => usage.isPlaying(src.url),
          onReady: isBg ? apply : () => rt.drawRef.current(),
          onError: isBg ? apply : undefined,
        })
      }

      // Synchronous background (solid/gradient/animated) or a warm image/video
      // cache — swap now; else swap once the async asset lands, with a fallback so
      // a slow/broken asset never freezes the previous backdrop.
      if (
        slideBackgroundReady(
          { background: baseBg },
          rt.imageCacheRef.current,
          rt.videoCacheRef.current
        )
      ) {
        apply()
      } else {
        if (baseBg.type === "image" && baseBg.imageUrl) {
          preloadImage(
            rt.imageCacheRef.current,
            baseBg.imageUrl,
            apply,
            "base theme background image"
          )
        }
        setTimeout(apply, ASSET_REVEAL_FALLBACK_MS)
      }
    }
  )

  return disposeSubscriptions([
    unlistenStage,
    unlistenMute,
    unlistenVisibility,
    unlistenBaseTheme,
  ])
}
