import * as thumbs from "@/lib/media/thumbnails"
import { createTaskQueue } from "@/lib/media/task-queue"
import { isTauri } from "@/lib/media-import"
import {
  generateImageThumbnail,
  storeMediaThumbnail,
} from "@/services/media-gateway"
import { videoThumbnail } from "@/services/video-thumbnail"
import { useMediaStore } from "./media-store"

/**
 * Background thumbnailer for the media library (desktop only).
 *
 * Watches the library and, for every image/video without a cached thumbnail,
 * generates one: images are decoded in the backend; videos have a frame
 * grabbed in the webview (one at a time, so at most one extra decoder is open)
 * and the JPEG written by the backend. Results are batched into a single
 * `setThumbnailPaths` store write per flush window, and persist with the
 * library, so each file is thumbnailed once — not on every launch.
 *
 * Each asset is attempted at most once per session (success or failure), so
 * an undecodable file can't loop. {@link invalidateThumbnail} allows exactly
 * one regeneration when a cached file has gone missing.
 */

/** Delay before the first scan, so start-up work isn't competing with it. */
const START_DELAY_MS = 2_000
/** Results are written to the store at most this often. */
const FLUSH_MS = 300

const attempted = new Set<string>()
const regenerated = new Set<string>()
const results = new Map<string, string | null>()
let flushTimer: ReturnType<typeof setTimeout> | null = null

function queueResult(assetId: string, path: string | null) {
  results.set(assetId, path)
  flushTimer ??= setTimeout(() => {
    flushTimer = null
    const batch = new Map(results)
    results.clear()
    useMediaStore.getState().setThumbnailPaths(batch)
  }, FLUSH_MS)
}

async function runJob(job: thumbs.ThumbnailJob): Promise<void> {
  const max = thumbs.THUMBNAIL_MAX_SIZE
  if (job.kind === "image") {
    queueResult(job.assetId, await generateImageThumbnail(job.filePath, max))
    return
  }
  const frame = await videoThumbnail(job.filePath, max)
  if (!frame) return
  queueResult(job.assetId, await storeMediaThumbnail(job.filePath, max, frame))
}

/**
 * Start the thumbnailer. Returns a disposer that stops watching the library
 * and drops queued (not yet started) work. A no-op outside Tauri.
 */
export function startMediaThumbnails(): () => void {
  if (!isTauri) return () => {}

  const key = (job: thumbs.ThumbnailJob) => job.assetId
  // Backend decodes are cheap to overlap; video grabs each hold a decoder.
  const imageQueue = createTaskQueue(runJob, { concurrency: 2, key })
  const videoQueue = createTaskQueue(runJob, { concurrency: 1, key })

  const scan = () => {
    for (const job of thumbs.thumbnailJobs(
      useMediaStore.getState().assets,
      attempted
    )) {
      attempted.add(job.assetId)
      ;(job.kind === "image" ? imageQueue : videoQueue).enqueue(job)
    }
  }

  const startTimer = setTimeout(scan, START_DELAY_MS)
  const unsubscribe = useMediaStore.subscribe((state, prev) => {
    if (state.assets !== prev.assets) scan()
  })

  return () => {
    clearTimeout(startTimer)
    unsubscribe()
    imageQueue.clear()
    videoQueue.clear()
  }
}

/**
 * A tile failed to load an asset's cached thumbnail (the cache file was
 * deleted or the source moved). Clear it so the thumbnailer regenerates it —
 * once per session; after that the tile falls back to its placeholder.
 */
export function invalidateThumbnail(assetId: string): void {
  if (regenerated.has(assetId)) return
  regenerated.add(assetId)
  attempted.delete(assetId)
  useMediaStore.getState().setThumbnailPaths(new Map([[assetId, null]]))
}
