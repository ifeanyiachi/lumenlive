import { memo, useCallback, useEffect, useRef } from "react"
import { renderSlide, type ScriptureRenderPayload } from "@/lib/slide-renderer"
import {
  releaseSlidePreview,
  runSlidePreviewEffect,
} from "@/lib/slide-renderer/preview-loop"
import {
  createLiveMotion,
  liveMotionRenderOptions,
  paintLiveTransition,
} from "@/lib/slide-renderer/live-motion"
import { getSlideImageCache } from "@/lib/slide-image-cache"
import { cn } from "@/lib/utils"
import type { Slide } from "@/types/slide"

interface SlideCanvasProps {
  slide: Slide
  /**
   * Mirror the audience "Clear": draw the slide backdrop but hide text/elements.
   * Undefined renders the full slide (default) — byte-identical to omitting it.
   */
  hideElements?: boolean
  /**
   * Live scripture payloads for scripture placeholders, keyed by element id (RF3c) —
   * lets a presented scripture slide fill its style-only placeholder through the same
   * verse-renderer draw passes the audience output uses, so the operator preview
   * matches. Omitted for ordinary slides.
   */
  scriptureContent?: Map<string, ScriptureRenderPayload>
  /**
   * Play the slide the way the audience output does when it goes live: its
   * transition from the previous slide and its entry/text-build animations.
   * Only the Live monitor sets this; other previews show the final state.
   */
  live?: boolean
  className?: string
}

/**
 * Shared operator slide preview — a 1920×1080 canvas driven by `renderSlide`, with
 * the video/animated-background loop owned by `runSlidePreviewEffect`. Replaces the
 * duplicated `SlidePreviewCanvas` (schedule preview) and `LiveSlideCanvas` (live
 * monitor); the audience/NDI output draws the same slide through the compositor's
 * `renderSlideContent`, so all three surfaces share one render path (D1).
 */
export const SlideCanvas = memo(function SlideCanvas({
  slide,
  hideElements,
  scriptureContent,
  live,
  className,
}: SlideCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const videoCacheRef = useRef<Map<string, HTMLVideoElement>>(new Map())
  const rafRef = useRef<number>(0)
  // Live-mode motion (transition snapshot + animation tracker), persistent so the
  // snapshot canvas is reused, and the slide currently on the canvas.
  const motionRef = useRef(createLiveMotion())
  const shownSlideRef = useRef<Slide | null>(null)

  const draw = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext("2d")
    if (!ctx) return
    canvas.width = 1920
    canvas.height = 1080
    renderSlide(
      ctx,
      slide,
      1920,
      1080,
      getSlideImageCache(),
      videoCacheRef.current,
      {
        frameTime: performance.now(),
        now: Date.now(),
        hideElements,
        scriptureContent,
        ...(live ? liveMotionRenderOptions(motionRef.current) : {}),
      }
    )
    if (live) {
      paintLiveTransition(ctx, 1920, 1080, motionRef.current, performance.now())
    }
  }, [slide, hideElements, scriptureContent, live])

  useEffect(() => {
    const dispose = runSlidePreviewEffect(
      slide,
      draw,
      { rafRef, videoRef, videoCache: videoCacheRef.current },
      live
        ? {
            motion: motionRef.current,
            canvas: canvasRef.current,
            previous: shownSlideRef.current,
            width: 1920,
            height: 1080,
            caches: {
              imageCache: getSlideImageCache(),
              videoCache: videoCacheRef.current,
            },
          }
        : undefined
    )
    shownSlideRef.current = slide
    return dispose
  }, [draw, slide, live])

  // The monitors remount this canvas whenever they switch content kind, so
  // free its cached videos on unmount — otherwise each switch away from a
  // video-background slide leaves a looping decoder running.
  useEffect(() => {
    const refs = { rafRef, videoRef, videoCache: videoCacheRef.current }
    return () => releaseSlidePreview(refs)
  }, [])

  return (
    <canvas
      ref={canvasRef}
      className={cn("max-h-full max-w-full", className)}
      style={{ aspectRatio: "16/9", objectFit: "contain" }}
    />
  )
})
