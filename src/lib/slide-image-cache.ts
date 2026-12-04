import { LruMap } from "@/lib/lru-map"

/**
 * Decoded slide/theme images shared by every operator preview and thumbnail.
 * Capped (least recently drawn first): it used to keep every image of every
 * deck or theme ever browsed for the whole session. On-screen previews read
 * their images each draw, which keeps them fresh; an evicted image is simply
 * reloaded by the next `ensureSlideImages` for it.
 */
const MAX_CACHED_IMAGES = 150
const cache: Map<string, HTMLImageElement> = new LruMap(MAX_CACHED_IMAGES)

export function getSlideImageCache(): Map<string, HTMLImageElement> {
  return cache
}

export function preloadSlideImage(url: string): Promise<HTMLImageElement> {
  const existing = cache.get(url)
  if (existing) return Promise.resolve(existing)

  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      cache.set(url, img)
      resolve(img)
    }
    img.onerror = reject
    img.src = url
  })
}

export function ensureSlideImages(
  imageUrl: string | undefined,
  onReady: () => void
): void {
  if (!imageUrl) return
  if (cache.has(imageUrl)) return
  preloadSlideImage(imageUrl)
    .then(onReady)
    .catch(() => {})
}
