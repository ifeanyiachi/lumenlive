import type { MediaAsset } from "@/types/media"

/**
 * Media-library thumbnail policy — which assets need a cached thumbnail, and
 * what a tile should display. Pure: the path → URL conversion is injected so
 * nothing here touches Tauri.
 *
 * Tiles used to load each full original image, and to mount a live `<video>`
 * per video asset (one decoder each), so the library got heavier with every
 * file. Now a background job writes a small thumbnail per asset to an on-disk
 * cache and tiles show that instead.
 */

/**
 * Longest edge of a generated thumbnail, in px. Library tiles are ~160 px
 * wide; 320 keeps them sharp at 2× display scaling.
 */
export const THUMBNAIL_MAX_SIZE = 320

/** Image formats the backend decoder can thumbnail (SVG/BMP are not built in). */
const DECODABLE_IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
])

export interface ThumbnailJob {
  assetId: string
  filePath: string
  /** Images are decoded by the backend; videos have a frame grabbed in the webview. */
  kind: "image" | "video"
}

function extension(path: string): string {
  return path.split(".").pop()?.toLowerCase() ?? ""
}

/**
 * The thumbnail job an asset needs, or null when it already has one (cached
 * path or browser-mode data URL), has no file, is audio, is an image format the
 * backend can't decode (those keep showing the original — SVG is cheap), or is
 * in `skip` (already attempted this session).
 */
export function thumbnailJobFor(
  asset: MediaAsset,
  skip: ReadonlySet<string>
): ThumbnailJob | null {
  if (asset.thumbnailPath || asset.thumbnailDataUrl) return null
  if (!asset.filePath || skip.has(asset.id)) return null
  if (asset.type === "video") {
    return { assetId: asset.id, filePath: asset.filePath, kind: "video" }
  }
  if (
    asset.type === "image" &&
    DECODABLE_IMAGE_EXTENSIONS.has(extension(asset.filePath))
  ) {
    return { assetId: asset.id, filePath: asset.filePath, kind: "image" }
  }
  return null
}

/** {@link thumbnailJobFor} over a list, dropping assets that need nothing. */
export function thumbnailJobs(
  assets: readonly MediaAsset[],
  skip: ReadonlySet<string>
): ThumbnailJob[] {
  const jobs: ThumbnailJob[] = []
  for (const asset of assets) {
    const job = thumbnailJobFor(asset, skip)
    if (job) jobs.push(job)
  }
  return jobs
}

/** What a media tile draws as its picture. */
export interface TileImage {
  src: string
  /** True for the generated cache file (a load error means it went stale). */
  cached: boolean
}

/**
 * The image a tile should show, or null for an icon placeholder.
 *
 * Priority: cached thumbnail → browser-mode data URL → the original file for
 * images only. Videos without a thumbnail get the placeholder (never a live
 * `<video>`) until their frame has been grabbed.
 */
export function tileImage(
  asset: Pick<
    MediaAsset,
    "type" | "filePath" | "thumbnailPath" | "thumbnailDataUrl"
  >,
  toSrc: (path: string) => string
): TileImage | null {
  if (asset.thumbnailPath) {
    return { src: toSrc(asset.thumbnailPath), cached: true }
  }
  if (asset.thumbnailDataUrl) {
    return { src: asset.thumbnailDataUrl, cached: false }
  }
  if (asset.type === "image" && asset.filePath) {
    return { src: toSrc(asset.filePath), cached: false }
  }
  return null
}
