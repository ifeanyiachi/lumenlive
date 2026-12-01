import { memo, useCallback, useEffect, useMemo, useRef } from "react"
import { renderSlide } from "@/lib/slide-renderer"
import {
  ensureSlideVideoFrames,
  getSlideVideoFrameCache,
} from "@/lib/slide-video-frame-cache"
import { getSlideImageCache, ensureSlideImages } from "@/lib/slide-image-cache"
import { presentCountdown } from "@/lib/theme/present/countdown"
import { countdownDisplayText } from "@/lib/countdown/display-text"
import type { CountdownTimer } from "@/types/alert"
import type { Theme } from "@/types/theme"

const W = 960
const H = 540

/**
 * The timer editor's preview for a themed timer: the chosen theme presented
 * exactly as the output will (same `presentCountdown` + slide renderer), with
 * the draft's on-screen text and format at a sample time. Picking another
 * theme swaps the whole composition at once. Single frame, no RAF — the
 * digits don't need to tick in an editor.
 */
export const ThemedTimerPreview = memo(function ThemedTimerPreview({
  theme,
  draft,
  sampleSeconds,
}: {
  theme: Theme
  draft: Pick<CountdownTimer, "displayText" | "showLabel" | "format">
  sampleSeconds: number
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const label = countdownDisplayText(draft)
  const showLabel = draft.showLabel !== false
  const slide = useMemo(() => {
    let n = 0
    return presentCountdown(
      theme,
      {
        type: "countdown",
        label,
        showLabel,
        remainingSeconds: sampleSeconds,
        format: draft.format,
      },
      () => `${theme.id}-editor-${n++}`
    )[0].slide
  }, [theme, label, showLabel, sampleSeconds, draft.format])

  const draw = useCallback(() => {
    const ctx = canvasRef.current?.getContext("2d")
    if (!ctx) return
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

  return <canvas ref={canvasRef} className="aspect-video w-full rounded-lg" />
})
