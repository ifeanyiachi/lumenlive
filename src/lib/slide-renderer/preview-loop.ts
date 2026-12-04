/**
 * Slide preview loop — the background/animation lifecycle shared by every operator
 * slide-canvas surface (schedule preview + live monitor). Extracted from the two
 * near-identical `SlidePreviewCanvas`/`LiveSlideCanvas` effects (D1) so the
 * video-element lifecycle and RAF branch live in one tested place.
 *
 * Given a slide, a `draw()` callback (the caller owns the canvas + `renderSlide`),
 * and a small bag of persistent refs, this runs the exact effect body both
 * components used to inline:
 *   1. draw once, then preload any image assets and redraw when they land;
 *   2. cancel the previous frame loop and pause the previous background video;
 *   3. start a per-frame redraw loop for an animated background, or play (and
 *      loop on) a video background — reusing a cached `<video>` when present,
 *      otherwise creating and caching one;
 *   4. play the slide's video elements (always muted on the operator side) and
 *      keep a redraw loop going while any are on the slide; cached videos the
 *      new slide does not use are paused;
 *   5. keep redrawing while text scrolls, and — on the live monitor, which
 *      passes `live` — while the slide's entry/text-build animation or
 *      transition plays (see `live-motion`), stopping once nothing moves.
 *
 * Returns a disposer that cancels the frame loop (call it on effect cleanup);
 * call {@link releaseSlidePreview} once on unmount to free cached videos. No
 * React/Zustand/Tauri here — only DOM primitives (`<video>`, `requestAnimationFrame`),
 * exactly as the slide/verse renderers use.
 */

import type { Slide } from "@/types/slide"
import {
  slideHasAnimatedBackground,
  slideHasScrollingText,
  slideHasTimer,
  slideHasVideoBackground,
} from "./predicates"
import { ensureSlideImages } from "@/lib/slide-image-cache"
import {
  ensureVideo,
  pauseVideosExcept,
  releaseVideoCache,
  slideVideoSources,
} from "./videos"
import {
  advanceLiveMotion,
  beginLiveMotion,
  liveMotionPending,
  type BeginLiveMotionInput,
  type LiveMotion,
} from "./live-motion"

/**
 * Persistent per-canvas handles the loop reads and mutates across effect runs.
 * The component owns these as `useRef`s so a re-run can cancel the prior frame
 * and pause the prior video, and so decoded videos survive slide changes.
 */
export interface SlidePreviewRefs {
  /** Active `requestAnimationFrame` handle (0 when idle). */
  rafRef: { current: number }
  /** The currently-playing background video, so a re-run can pause it. */
  videoRef: { current: HTMLVideoElement | null }
  /** url → decoded `<video>`, reused across slides to avoid re-decoding. */
  videoCache: Map<string, HTMLVideoElement>
}

/**
 * Live-monitor motion: the persistent {@link LiveMotion} the caller's `draw`
 * reads (via `liveMotionRenderOptions` / `paintLiveTransition`), plus what
 * {@link beginLiveMotion} needs to snapshot the outgoing slide.
 */
export interface SlidePreviewLive extends Omit<BeginLiveMotionInput, "now"> {
  motion: LiveMotion
}

/**
 * Run the slide-preview effect body once and return its cleanup. Without
 * `live`, behaviour matches the two inline effects it replaced (plus a redraw
 * loop for scrolling text, which they never ran — so scrolling text froze).
 */
export function runSlidePreviewEffect(
  slide: Slide,
  draw: () => void,
  refs: SlidePreviewRefs,
  live?: SlidePreviewLive
): () => void {
  if (live) {
    const { motion, ...input } = live
    beginLiveMotion(motion, slide, { ...input, now: performance.now() })
  }
  draw()

  if (slide.background.type === "image") {
    ensureSlideImages(slide.background.imageUrl, draw)
  }
  for (const el of slide.elements) {
    if (el.type === "image") ensureSlideImages(el.imageUrl, draw)
  }

  cancelAnimationFrame(refs.rafRef.current)
  if (refs.videoRef.current) {
    refs.videoRef.current.pause()
  }
  const videoSources = slideVideoSources(slide)
  pauseVideosExcept(refs.videoCache, new Set(videoSources.map((v) => v.url)))

  // One loop per run. Continuous content (animated background, timer, scrolling
  // text, playing video) keeps it going forever; a live entry animation or
  // transition keeps it going only until it finishes.
  let continuous = false
  let running = false
  const startLoop = () => {
    continuous = true
    ensureLoop()
  }
  const ensureLoop = () => {
    if (running) return
    running = true
    const tick = () => {
      if (live) advanceLiveMotion(live.motion, performance.now())
      draw()
      if (continuous || (live && liveMotionPending(live.motion))) {
        refs.rafRef.current = requestAnimationFrame(tick)
      } else {
        running = false
      }
    }
    refs.rafRef.current = requestAnimationFrame(tick)
  }

  // Set by the disposer. A video whose data lands after this run was disposed
  // (slide changed or canvas unmounted) must not start playing or start a
  // frame loop — nothing would ever cancel either.
  let disposed = false

  const elementVideos = videoSources.filter(
    (v) =>
      !slideHasVideoBackground(slide) || v.url !== slide.background.videoUrl
  )
  for (const src of elementVideos) {
    ensureVideo(refs.videoCache, src, {
      forceMute: true,
      onReady: draw,
      shouldPlay: () => !disposed,
    })
  }

  if (
    slideHasAnimatedBackground(slide) ||
    slideHasTimer(slide) ||
    slideHasScrollingText(slide)
  ) {
    startLoop()
  } else if (elementVideos.length > 0 && !slideHasVideoBackground(slide)) {
    // Video elements move every frame; the video-background branch below runs
    // its own loop (which also repaints these), so only start one here.
    startLoop()
  } else if (slideHasVideoBackground(slide)) {
    const url = slide.background.videoUrl!
    const cached = refs.videoCache.get(url)
    if (cached) {
      refs.videoRef.current = cached
      cached.currentTime = 0
      void cached.play()
      startLoop()
    } else {
      const video = document.createElement("video")
      video.muted = true
      video.loop = true
      video.playsInline = true
      video.src = url
      video.onloadeddata = () => {
        // Cache it either way so revisiting the slide reuses the decode; a
        // paused, unreferenced element is garbage-collected normally.
        refs.videoCache.set(url, video)
        if (disposed) return
        refs.videoRef.current = video
        void video.play()
        startLoop()
      }
      video.load()
    }
  }

  if (live && liveMotionPending(live.motion)) ensureLoop()

  return () => {
    disposed = true
    cancelAnimationFrame(refs.rafRef.current)
  }
}

/**
 * Unmount teardown for a slide-preview canvas: cancel its loop and release
 * every cached `<video>`. The per-run disposer deliberately keeps the cache
 * (decoded videos are reused across slide changes); this is the once-only
 * cleanup that stops those decoders when the canvas itself goes away.
 */
export function releaseSlidePreview(refs: SlidePreviewRefs): void {
  cancelAnimationFrame(refs.rafRef.current)
  refs.videoRef.current = null
  releaseVideoCache(refs.videoCache)
}
