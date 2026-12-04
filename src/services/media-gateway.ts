/**
 * Gateway for the media-library backend commands: importing (probing or
 * copying files into the managed library) and the on-disk thumbnail cache.
 * Owns the command names and the import-progress event string so nothing else
 * hardcodes them. Tauri APIs are imported lazily so modules that import this
 * still load under plain browser dev.
 */
import type { MediaFileInfo } from "@/types/media"

/** Emitted by `copy_media_to_library` after each file: `{ current, total }`. */
const IMPORT_PROGRESS_EVENT = "media-import-progress"

/**
 * Copy files into the app-managed library folder, reporting progress per
 * file. The progress listener is removed when the call settles, success or
 * failure, so it can never outlive the import.
 */
export async function copyMediaToLibrary(
  paths: string[],
  onProgress?: (current: number, total: number) => void
): Promise<MediaFileInfo[]> {
  const [{ invoke }, { listen }] = await Promise.all([
    import("@tauri-apps/api/core"),
    import("@tauri-apps/api/event"),
  ])
  const unlisten = onProgress
    ? await listen<{ current: number; total: number }>(
        IMPORT_PROGRESS_EVENT,
        (e) => onProgress(e.payload.current, e.payload.total)
      )
    : null
  try {
    return await invoke<MediaFileInfo[]>("copy_media_to_library", { paths })
  } finally {
    unlisten?.()
  }
}

/**
 * Path to a cached thumbnail of a local image, generated on first request
 * (decoded off the main thread in the backend). Rejects when the image can't
 * be decoded (e.g. SVG/BMP, which the backend decoder doesn't handle).
 */
export async function generateImageThumbnail(
  path: string,
  maxSize: number
): Promise<string> {
  const { invoke } = await import("@tauri-apps/api/core")
  return invoke<string>("generate_image_thumbnail", { path, maxSize })
}

/**
 * Write a webview-produced JPEG thumbnail (a grabbed video frame, as a
 * `data:image/jpeg;base64,…` URL) into the cache, keyed by its source file.
 * Returns the cached path.
 */
export async function storeMediaThumbnail(
  path: string,
  maxSize: number,
  jpegDataUrl: string
): Promise<string> {
  const { invoke } = await import("@tauri-apps/api/core")
  const dataBase64 = jpegDataUrl.slice(jpegDataUrl.indexOf(",") + 1)
  return invoke<string>("store_media_thumbnail", {
    path,
    maxSize,
    dataBase64,
  })
}
