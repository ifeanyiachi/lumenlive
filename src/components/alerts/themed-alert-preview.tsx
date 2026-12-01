import { memo, useCallback, useEffect, useMemo, useRef } from "react"
import { renderSlide } from "@/lib/slide-renderer"
import {
  ensureSlideVideoFrames,
  getSlideVideoFrameCache,
} from "@/lib/slide-video-frame-cache"
import { getSlideImageCache, ensureSlideImages } from "@/lib/slide-image-cache"
import { presentOverlay } from "@/lib/theme/present"
import { alertOverlayContent } from "@/lib/alerts/alert-content"
import { CONTENT_COLORS } from "@/lib/content-colors"
import type { AlertTemplate } from "@/types/alert"
import type { Theme } from "@/types/theme"

const W = 960
const H = 540

/**
 * The alert editor's preview for a themed template: the overlay theme presented
 * exactly as the output will (same `alertOverlayContent` + `presentOverlay` +
 * slide renderer), over black standing in for the live picture. Single frame,
 * no RAF — an alert is static while it is up.
 */
export const ThemedAlertPreview = memo(function ThemedAlertPreview({
  theme,
  template,
  message,
}: {
  theme: Theme
  template: Pick<AlertTemplate, "name">
  message: string
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const slide = useMemo(() => {
    let n = 0
    return presentOverlay(
      theme,
      alertOverlayContent(template, message, theme),
      () => `${theme.id}-alert-preview-${n++}`
    )[0].slide
  }, [theme, template, message])

  const draw = useCallback(() => {
    const ctx = canvasRef.current?.getContext("2d")
    if (!ctx) return
    ctx.fillStyle = CONTENT_COLORS.black
    ctx.fillRect(0, 0, W, H)
    renderSlide(
      ctx,
      slide,
      W,
      H,
      getSlideImageCache(),
      getSlideVideoFrameCache()
    )
  }, [slide])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    canvas.width = W
    canvas.height = H
    draw()
    if (slide.background.type === "image")
      ensureSlideImages(slide.background.imageUrl, draw)
    for (const el of slide.elements) {
      if (el.type === "image" && el.imageUrl)
        ensureSlideImages(el.imageUrl, draw)
    }
    // A video background/element shows its first frame (no playback here).
    ensureSlideVideoFrames(slide, draw)
  }, [draw, slide])

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      className="aspect-video w-full rounded-md border border-border"
    />
  )
})
