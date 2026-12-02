import { memo, useCallback, useEffect, useMemo, useRef } from "react"
import { useBroadcastStore, useAlertStore, useCountdownStore } from "@/stores"
import { useThemesStore } from "@/stores/themes"
import { buildThemeRegistry } from "@/lib/theme/registry"
import { safeFileSrc } from "@/lib/media/safe-file-src"
import {
  activeOverlayThemes,
  drawOperatorOverlays,
  overlaysNeedAnimation,
  overlayThemesNeedAnimation,
} from "@/lib/broadcast-output/operator-overlay-data"
import { preloadSlideAssets } from "@/lib/broadcast-output/asset-cache"
import {
  ensureVideo,
  pauseVideosExcept,
  slideVideoSources,
} from "@/lib/slide-renderer/videos"
import { cn } from "@/lib/utils"

/**
 * Operator overlay layer for the "Live display" — a single 1920×1080 canvas that
 * reuses the audience painters (props / alert bars / countdowns) through
 * `drawOperatorOverlays` (D2). It replaces the old DOM mirrors (`PropsOverlay`,
 * `AlertPreviewOverlay`), which re-implemented the same overlays a second way and
 * drifted from the audience by construction — different marquee timing, no
 * countdown mirror at all, alerts stacked over Black. Drawing through the exact
 * audience painters makes the operator's mirror a faithful reflection of the
 * projector/NDI feed: same geometry, same scroll, same overlay order.
 *
 * The canvas letterboxes exactly like `SlideCanvas` (16:9,
 * `object-contain`) inside the same `inset-3` content box, so overlays land where
 * they do on the audience relative to the content. `pointer-events-none` and
 * layered below the Logo/Black finishers (z-20) so Black covers overlays — as on
 * the audience, where `paintLogoAndBlackout` runs after `paintOverlays`.
 */
export const OverlayCanvas = memo(function OverlayCanvas({
  className,
}: {
  className?: string
}) {
  const props = useBroadcastStore((s) => s.props)
  const customThemes = useThemesStore((s) => s.customThemes)
  const themes = useMemo(() => buildThemeRegistry(customThemes), [customThemes])
  const activeAlerts = useAlertStore((s) => s.activeAlerts)
  const alertTemplates = useAlertStore((s) => s.templates)
  const activeCountdowns = useCountdownStore((s) => s.activeCountdowns)
  const timers = useCountdownStore((s) => s.timers)

  const canvasRef = useRef<HTMLCanvasElement>(null)
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map())
  const videoCacheRef = useRef<Map<string, HTMLVideoElement>>(new Map())
  const rafRef = useRef<number>(0)

  const draw = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext("2d")
    if (!ctx) return
    // Assigning width resets + clears the canvas each frame (as SlideCanvas does).
    canvas.width = 1920
    canvas.height = 1080
    drawOperatorOverlays(
      ctx,
      1920,
      1080,
      { props, activeAlerts, alertTemplates, activeCountdowns, timers, themes },
      imageCacheRef.current,
      Date.now(),
      videoCacheRef.current,
      performance.now()
    )
  }, [props, activeAlerts, alertTemplates, activeCountdowns, timers, themes])

  // Preload image props. The painter looks the image up by the RAW `imageUrl`, so
  // cache under that key; the loaded `src` goes through `safeFileSrc` for the
  // main window's asset protocol (the audience output loads raw asset URLs).
  useEffect(() => {
    for (const prop of props) {
      if (
        prop.type === "image" &&
        prop.imageUrl &&
        !imageCacheRef.current.has(prop.imageUrl)
      ) {
        const key = prop.imageUrl
        const img = new Image()
        img.onload = () => {
          imageCacheRef.current.set(key, img)
          draw()
        }
        img.src = safeFileSrc(key)
      }
    }
  }, [props, draw])

  // Preload the images of the themes live alerts/countdowns paint with. Theme
  // image urls are already webview-loadable (as on the audience, which loads
  // them raw), so they need no `safeFileSrc`; cached urls are a no-op.
  const overlayThemes = useMemo(
    () =>
      activeOverlayThemes({
        activeAlerts,
        alertTemplates,
        activeCountdowns,
        timers,
        themes,
      }),
    [activeAlerts, alertTemplates, activeCountdowns, timers, themes]
  )
  useEffect(() => {
    for (const theme of overlayThemes) {
      preloadSlideAssets(theme, imageCacheRef.current, draw)
    }
  }, [overlayThemes, draw])

  // Play those themes' videos (always muted — the operator never hears a
  // second copy of the audience audio) and pause any no longer on screen.
  const overlayVideos = useMemo(
    () => slideVideoSources(...overlayThemes),
    [overlayThemes]
  )
  useEffect(() => {
    const cache = videoCacheRef.current
    pauseVideosExcept(cache, new Set(overlayVideos.map((v) => v.url)))
    for (const src of overlayVideos) {
      ensureVideo(cache, src, { forceMute: true })
    }
  }, [overlayVideos])
  // Release every decoded video on unmount.
  useEffect(() => {
    const cache = videoCacheRef.current
    return () => {
      for (const v of cache.values()) {
        v.pause()
        v.src = ""
      }
      cache.clear()
    }
  }, [])

  // Whether a live alert/countdown theme moves on its own (video, animated
  // background, scrolling text, timer) and so needs per-frame redraws.
  const themeMotion = useMemo(
    () => overlayThemesNeedAnimation(overlayThemes),
    [overlayThemes]
  )

  // One draw on any change; a per-frame RAF only while something animates (a
  // marquee scrolls, a countdown ticks/flashes, a theme moves) — static
  // props/alerts need none.
  useEffect(() => {
    draw()
    if (!overlaysNeedAnimation(props, activeCountdowns.length, themeMotion))
      return
    const loop = () => {
      draw()
      rafRef.current = requestAnimationFrame(loop)
    }
    rafRef.current = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(rafRef.current)
  }, [draw, props, activeCountdowns.length, themeMotion])

  return (
    <div
      className={cn(
        "pointer-events-none absolute inset-3 z-[15] flex items-center justify-center",
        className
      )}
    >
      <canvas
        ref={canvasRef}
        className="max-h-full max-w-full"
        style={{ aspectRatio: "16/9", objectFit: "contain" }}
      />
    </div>
  )
})
