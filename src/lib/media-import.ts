import type { MediaAsset, MediaType } from "@/types/media"

/**
 * Pure, browser-safe media-import helpers: supported extensions, type
 * detection, and the browser `File` path. The desktop path (OS paths → assets,
 * copy into the managed library) lives in `services/media-import-service`.
 */

export const IMAGE_EXTENSIONS = [
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "bmp",
  "svg",
]
export const VIDEO_EXTENSIONS = ["mp4", "webm", "mov", "avi", "mkv"]
export const AUDIO_EXTENSIONS = [
  "mp3",
  "wav",
  "ogg",
  "flac",
  "aac",
  "m4a",
  "wma",
]

/** `<input accept=…>` / dialog-friendly list of every supported extension. */
export const ALL_EXTENSIONS = [
  ...IMAGE_EXTENSIONS,
  ...VIDEO_EXTENSIONS,
  ...AUDIO_EXTENSIONS,
]

export const isTauri =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window

/** Resolve a media kind from a file name or path, or `null` if unsupported. */
export function getMediaType(nameOrPath: string): MediaType | null {
  const ext = nameOrPath.split(".").pop()?.toLowerCase() ?? ""
  if (IMAGE_EXTENSIONS.includes(ext)) return "image"
  if (VIDEO_EXTENSIONS.includes(ext)) return "video"
  if (AUDIO_EXTENSIONS.includes(ext)) return "audio"
  return null
}

/** The file name part of a path (either separator). */
export function baseName(path: string): string {
  return path.replace(/\\/g, "/").split("/").pop() ?? path
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

/**
 * Browser fallback: turn `File` objects (from an `<input>` or an HTML5 drop)
 * into media assets. Images get an inline data-URL thumbnail.
 */
export async function filesToAssets(
  files: File[] | FileList,
  onProgress?: (current: number, total: number) => void
): Promise<MediaAsset[]> {
  const arr = Array.from(files)
  const assets: MediaAsset[] = []

  for (let i = 0; i < arr.length; i++) {
    const file = arr[i]
    const mediaType = getMediaType(file.name)
    if (mediaType) {
      let thumbnailDataUrl: string | undefined
      if (mediaType === "image") {
        try {
          thumbnailDataUrl = await fileToDataUrl(file)
        } catch {
          /* no thumbnail */
        }
      }
      assets.push({
        id: crypto.randomUUID(),
        name: file.name,
        type: mediaType,
        filePath: file.name,
        thumbnailDataUrl,
        fileSize: file.size,
        tags: [],
        addedAt: Date.now(),
      })
    }
    onProgress?.(i + 1, arr.length)
  }

  return assets
}
