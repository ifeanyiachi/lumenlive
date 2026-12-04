import type {
  SlideBackground,
  SlideElement,
  SlideVideoElement,
} from "@/types/slide"

/**
 * Video lifecycle for slide-shaped content — slides (song decks included),
 * themes painted as overlays, and the base backdrop.
 *
 * `renderSlide` draws a video background or video element only from a live,
 * playing `<video>` in its `videoCache`, keyed by the raw `videoUrl`; it never
 * loads anything itself. This module is the one place that knows which videos a
 * piece of content needs ({@link slideVideoSources}) and how to get them into
 * the cache playing ({@link ensureVideo}).
 *
 * Several things draw from one cache at once on the output (the live slide, the
 * base backdrop, alert/countdown themes), so nothing may simply pause every
 * cached video when its own content changes — that would freeze the others.
 * {@link createVideoUsage} records which urls each owner currently needs, and
 * {@link pauseVideosExcept} pauses only what no owner uses. On the output, an
 * owner can also be *hidden* (Black/Logo cover everything, Clear hides the
 * slide): {@link syncVideoPlayback} pauses videos only hidden owners use and
 * resumes them, from where they stopped, once an owner is shown again.
 *
 * DOM primitives only (`<video>`); no React/Zustand/Tauri — the same footing as
 * `preview-loop.ts`.
 */

/** One video a piece of content needs, with how it should play. */
export interface VideoSource {
  url: string
  muted: boolean
  loop: boolean
}

type VideoContent = { background: SlideBackground; elements: SlideElement[] }

/**
 * Every video the given content needs: each background video (always muted and
 * looping, as background videos always have been) and each visible video
 * element (its own `muted`/`loop`). Deduped by url, first occurrence wins — so a
 * url used as both a background and an element plays as the background.
 *
 * PURE.
 */
export function slideVideoSources(...contents: VideoContent[]): VideoSource[] {
  const out: VideoSource[] = []
  const seen = new Set<string>()
  const add = (src: VideoSource) => {
    if (!src.url || seen.has(src.url)) return
    seen.add(src.url)
    out.push(src)
  }
  for (const content of contents) {
    const bg = content.background
    if (bg.type === "video" && bg.videoUrl) {
      add({ url: bg.videoUrl, muted: true, loop: true })
    }
  }
  for (const content of contents) {
    for (const el of content.elements) {
      if (el.type !== "video" || el.visible === false) continue
      const v = el as SlideVideoElement
      add({ url: v.videoUrl, muted: v.muted, loop: v.loop })
    }
  }
  return out
}

export interface EnsureVideoOptions {
  /** Seek to the start before playing (a fresh appearance, not a continuation). */
  restart?: boolean
  /**
   * Load CORS-clean. The output window needs this: NDI reads the canvas back
   * and a tainted canvas would drop every NDI frame.
   */
  crossOrigin?: boolean
  /** Mute regardless of the source (operator previews never play audio). */
  forceMute?: boolean
  /** Fires once the video can paint — immediately if it already can. */
  onReady?: () => void
  /** Fires if a new video fails to load. */
  onError?: () => void
  /**
   * Asked at the moment playback would start (now, or once data lands); `false`
   * leaves the video loaded but paused — e.g. it arrived while the output is on
   * Black. Defaults to always playing.
   */
  shouldPlay?: () => boolean
}

/**
 * Get `src` into `cache` and playing. A cached video has its mute/loop settings
 * re-applied and is resumed (from the start when `restart`); otherwise a new
 * `<video>` is created, cached immediately (so concurrent callers share it — the
 * renderer skips it until `readyState >= 2`), and played once its data lands.
 */
export function ensureVideo(
  cache: Map<string, HTMLVideoElement>,
  src: VideoSource,
  opts: EnsureVideoOptions = {}
): HTMLVideoElement {
  const muted = opts.forceMute || src.muted
  const cached = cache.get(src.url)
  if (cached) {
    cached.muted = muted
    cached.loop = src.loop
    if (opts.restart) cached.currentTime = 0
    if (opts.shouldPlay?.() ?? true) play(cached)
    if (cached.readyState >= 2) opts.onReady?.()
    else if (opts.onReady) {
      cached.addEventListener("loadeddata", () => opts.onReady?.(), {
        once: true,
      })
    }
    return cached
  }

  const video = document.createElement("video")
  if (opts.crossOrigin) video.crossOrigin = "anonymous"
  video.muted = muted
  video.loop = src.loop
  video.playsInline = true
  video.src = src.url
  video.onloadeddata = () => {
    if (opts.shouldPlay?.() ?? true) play(video)
    opts.onReady?.()
  }
  video.onerror = () => {
    console.warn("[slide-videos] failed to load video", { url: src.url })
    opts.onError?.()
  }
  cache.set(src.url, video)
  video.load()
  return video
}

/**
 * Play, falling back to muted playback if the webview refuses audible autoplay —
 * a silent video beats a frozen frame on the projector.
 */
function play(video: HTMLVideoElement): void {
  const attempt = video.play()
  if (!attempt) return
  attempt.catch(() => {
    if (video.muted) return
    video.muted = true
    void video.play()?.catch(() => {})
  })
}

/** Pause every cached video whose url is not in `keep`. */
export function pauseVideosExcept(
  cache: Map<string, HTMLVideoElement>,
  keep: ReadonlySet<string>
): void {
  for (const [url, video] of cache) {
    if (!keep.has(url)) video.pause()
  }
}

/**
 * Fully release one `<video>`: stop playback, drop its handlers, and detach its
 * source so the webview frees the decoder and buffered data.
 *
 * Pausing alone is not enough — a detached element that is still *playing* is
 * kept alive by the media pipeline even after nothing references it, so an
 * unmounted canvas that only paused (or forgot to pause) leaks a decoder for
 * the rest of the session. `removeAttribute("src")` + `load()` is the spec'd
 * way to reset a media element; assigning `src = ""` instead resolves to the
 * document URL, fires an error and attempts a load.
 */
export function releaseVideo(video: HTMLVideoElement): void {
  video.onloadeddata = null
  video.onerror = null
  clearMediaSource(video)
}

/**
 * Stop a reusable media element and free its source, keeping its handlers so
 * it can be given a new `src` later (the output's single media-layer video
 * and audio elements). See {@link releaseVideo} for why not `src = ""`.
 */
export function clearMediaSource(media: HTMLMediaElement): void {
  media.pause()
  media.removeAttribute("src")
  media.load()
}

/** {@link releaseVideo} every cached video and empty the cache. */
export function releaseVideoCache(cache: Map<string, HTMLVideoElement>): void {
  for (const video of cache.values()) releaseVideo(video)
  cache.clear()
}

/**
 * Release cached videos no owner uses, keeping the last `spare` of them (in
 * the cache's iteration order — recency when it is an `LruMap`, creation order
 * for a plain `Map`) so stepping back to a just-left slide doesn't reload its
 * video. The output window's cache otherwise kept every background video ever
 * shown — paused but holding its buffers and decoder state — for the life of
 * the window. Videos in `inUse` are never touched.
 */
export function releaseUnusedVideos(
  cache: Map<string, HTMLVideoElement>,
  inUse: ReadonlySet<string>,
  spare: number
): void {
  // Oldest first in iteration order.
  const unused = [...cache.keys()].filter((url) => !inUse.has(url))
  for (const url of unused.slice(0, Math.max(0, unused.length - spare))) {
    releaseVideo(cache.get(url)!)
    cache.delete(url)
  }
}

/** The groups of video drawn on the output. */
export type VideoOwner = "slide" | "base" | "overlays"

/** Which video urls each owner (e.g. "slide", "base", "overlays") is using. */
export interface VideoUsage {
  /** Replace an owner's urls; returns the urls it used before. */
  set(owner: string, urls: readonly string[]): ReadonlySet<string>
  /** The union of every owner's urls. */
  inUse(): Set<string>
  /** Mark which owners are currently not visible (replaces the previous set). */
  setHidden(owners: Iterable<string>): void
  /** Whether `url` is used by at least one visible owner — i.e. should play. */
  isPlaying(url: string): boolean
}

/**
 * Track video usage per owner. PURE data (no DOM): callers pair it with
 * {@link pauseVideosExcept} so changing one owner's content never pauses a
 * video another owner is still drawing. The returned "previous urls" lets a
 * caller continue (rather than restart) a video that stays in use across an
 * update — e.g. a song's background video across lyric slides.
 */
export function createVideoUsage(): VideoUsage {
  const owners = new Map<string, ReadonlySet<string>>()
  let hidden = new Set<string>()
  return {
    set(owner, urls) {
      const prev = owners.get(owner) ?? new Set<string>()
      owners.set(owner, new Set(urls))
      return prev
    },
    inUse() {
      const all = new Set<string>()
      for (const urls of owners.values()) for (const u of urls) all.add(u)
      return all
    },
    setHidden(next) {
      hidden = new Set(next)
    },
    isPlaying(url) {
      for (const [owner, urls] of owners) {
        if (!hidden.has(owner) && urls.has(url)) return true
      }
      return false
    },
  }
}

/**
 * Bring every cached video in line with `usage`: pause any no visible owner
 * needs, and resume (without seeking) any that one does but that is paused —
 * so a clip held under Black picks up where it stopped.
 */
export function syncVideoPlayback(
  cache: Map<string, HTMLVideoElement>,
  usage: VideoUsage
): void {
  for (const [url, video] of cache) {
    if (usage.isPlaying(url)) {
      if (video.paused) play(video)
    } else {
      video.pause()
    }
  }
}

/** What the output frame currently shows, as far as video visibility goes. */
export interface OutputVideoVisibility {
  blackout: boolean
  logo: boolean
  clear: boolean
  /**
   * A transparent slide is live, so the base backdrop shows through behind it.
   * Behind any opaque slide (or media, or idle black) the backdrop is covered.
   */
  baseBehindContent: boolean
}

/**
 * Which owners' videos the output frame cannot show right now, mirroring the
 * compositor: Black and Logo cover everything (overlays included); Clear shows
 * the base backdrop and overlays but not the slide; otherwise the base backdrop
 * is visible only behind transparent content.
 *
 * PURE.
 */
export function hiddenVideoOwners(v: OutputVideoVisibility): VideoOwner[] {
  if (v.blackout || v.logo) return ["slide", "base", "overlays"]
  if (v.clear) return ["slide"]
  return v.baseBehindContent ? [] : ["base"]
}
