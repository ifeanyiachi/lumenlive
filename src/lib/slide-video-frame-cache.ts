import { slideVideoSources } from "@/lib/slide-renderer/videos"
import type { SlideBackground, SlideElement } from "@/types/slide"

/**
 * Still frames for slide videos in static thumbnails — the video counterpart of
 * `slide-image-cache.ts`.
 *
 * Thumbnails (theme pickers, schedule items, the slide strip, song previews)
 * draw once, so they need a video's first frame, not playback. Each url is
 * decoded once into a muted, paused `<video>` shared by every thumbnail; the
 * renderer draws it as a still once `readyState >= 2`.
 *
 * Capped ({@link MAX_FRAMES}, oldest evicted and released) so browsing a large
 * library cannot keep an unbounded number of decoders alive.
 */

const MAX_FRAMES = 24

const cache = new Map<string, HTMLVideoElement>()
const waiting = new Map<string, Array<() => void>>()

/** The shared still-frame cache, for `renderSlide`'s `videoCache` argument. */
export function getSlideVideoFrameCache(): Map<string, HTMLVideoElement> {
  return cache
}

/**
 * Make sure every video `content` uses has a decoded first frame, calling
 * `onReady` (once per url) when one that wasn't ready yet becomes drawable.
 */
export function ensureSlideVideoFrames(
  content: { background: SlideBackground; elements: SlideElement[] },
  onReady: () => void
): void {
  for (const { url } of slideVideoSources(content)) {
    const cached = cache.get(url)
    if (cached && cached.readyState >= 2) continue
    const callbacks = waiting.get(url)
    if (callbacks) {
      callbacks.push(onReady)
      continue
    }
    waiting.set(url, [onReady])

    const video = document.createElement("video")
    video.muted = true
    video.playsInline = true
    video.preload = "auto"
    video.src = url
    const settle = () => {
      const pending = waiting.get(url) ?? []
      waiting.delete(url)
      for (const cb of pending) cb()
    }
    video.onloadeddata = settle
    video.onerror = () => waiting.delete(url)
    cache.set(url, video)
    evictOverflow()
    video.load()
  }
}

function evictOverflow(): void {
  while (cache.size > MAX_FRAMES) {
    const [oldestUrl, oldest] = cache.entries().next().value!
    oldest.removeAttribute("src")
    oldest.load()
    cache.delete(oldestUrl)
    waiting.delete(oldestUrl)
  }
}

/** Clear everything (tests). */
export function resetSlideVideoFrameCache(): void {
  cache.clear()
  waiting.clear()
}
