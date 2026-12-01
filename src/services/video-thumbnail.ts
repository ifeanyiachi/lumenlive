import { safeFileSrc } from "@/lib/media/safe-file-src"

/** Give up on a video that won't load or seek in this long. */
const TIMEOUT_MS = 8_000

/**
 * A still from a local video, as a small JPEG data URL, or null when the
 * webview can't decode it. Taken a little way in (10%, at most 5 s) to avoid
 * the often-black first frame. The element is torn down either way.
 */
export function videoThumbnail(
  path: string,
  maxSize: number
): Promise<string | null> {
  return new Promise((resolve) => {
    const video = document.createElement("video")
    let settled = false
    const finish = (result: string | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      video.removeAttribute("src")
      video.load()
      resolve(result)
    }
    const timer = setTimeout(() => finish(null), TIMEOUT_MS)
    video.muted = true
    video.playsInline = true
    video.preload = "auto"
    // The asset protocol allows CORS, so the canvas stays readable.
    video.crossOrigin = "anonymous"
    video.onerror = () => finish(null)
    video.onloadedmetadata = () => {
      const d = video.duration
      video.currentTime = Number.isFinite(d) && d > 0 ? Math.min(d * 0.1, 5) : 0
    }
    video.onseeked = () => {
      const w = video.videoWidth
      const h = video.videoHeight
      if (!w || !h) return finish(null)
      const scale = Math.min(1, maxSize / Math.max(w, h))
      const canvas = document.createElement("canvas")
      canvas.width = Math.round(w * scale)
      canvas.height = Math.round(h * scale)
      const ctx = canvas.getContext("2d")
      if (!ctx) return finish(null)
      try {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
        finish(canvas.toDataURL("image/jpeg", 0.7))
      } catch {
        // A tainted canvas (no CORS) can't be read.
        finish(null)
      }
    }
    video.src = safeFileSrc(path)
  })
}
