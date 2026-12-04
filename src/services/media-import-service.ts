/**
 * Turning OS file paths into media-library assets — the desktop (Tauri) side
 * of media import. Moved out of `lib/media-import` (which keeps the pure,
 * browser-safe helpers) because it talks to the backend: it copies files into
 * the managed library through the media gateway and reads file sizes through
 * the fs plugin. The import mode is a parameter rather than a settings-store
 * read, so this module stays below the stores in the dependency order.
 */
import type { MediaAsset, MediaImportMode } from "@/types/media"
import { baseName, getMediaType, isTauri } from "@/lib/media-import"
import { copyMediaToLibrary } from "@/services/media-gateway"

let statFnPromise: Promise<
  ((p: string) => Promise<{ size: number }>) | null
> | null = null

function getStatFn() {
  if (!isTauri) return Promise.resolve(null)
  statFnPromise ??= import("@tauri-apps/plugin-fs")
    .then((fs) => fs.stat as (p: string) => Promise<{ size: number }>)
    .catch(() => null)
  return statFnPromise
}

/**
 * Copy imported paths into the app-managed library folder (import mode
 * "copy"). Returns managed assets built from the backend's returned paths, or
 * `null` if the backend command is unavailable (caller falls back to
 * referencing). The backend reports progress after each copied file.
 */
async function copiedPathsToAssets(
  paths: string[],
  onProgress?: (current: number, total: number) => void
): Promise<MediaAsset[] | null> {
  try {
    const infos = await copyMediaToLibrary(paths, onProgress)
    return infos.map((info) => ({
      id: crypto.randomUUID(),
      name: info.name,
      type: info.mediaType,
      filePath: info.path,
      width: info.width,
      height: info.height,
      fileSize: info.size,
      tags: [],
      addedAt: Date.now(),
      managed: true,
    }))
  } catch {
    return null
  }
}

/**
 * Turn OS file paths (from a native drop or the file dialog) into media assets,
 * skipping unsupported types.
 *
 * In import mode "copy" (Tauri only) each file is copied into the app-managed
 * library folder and the asset points at that copy (`managed: true`). In
 * "reference" mode nothing is copied — the original path is stored and sizes
 * are filled in via `stat` when available.
 */
export async function pathsToAssets(
  paths: string[],
  mode: MediaImportMode,
  onProgress?: (current: number, total: number) => void
): Promise<MediaAsset[]> {
  if (isTauri && mode === "copy") {
    const copied = await copiedPathsToAssets(paths, onProgress)
    if (copied) return copied
    // Backend copy unavailable — fall through to referencing the originals.
  }

  const statFn = await getStatFn()
  const assets: MediaAsset[] = []

  for (let i = 0; i < paths.length; i++) {
    const filePath = paths[i]
    const mediaType = getMediaType(filePath)
    if (mediaType) {
      let fileSize = 0
      if (statFn) {
        try {
          fileSize = (await statFn(filePath)).size
        } catch {
          /* size stays 0 */
        }
      }
      assets.push({
        id: crypto.randomUUID(),
        name: baseName(filePath),
        type: mediaType,
        filePath,
        fileSize,
        tags: [],
        addedAt: Date.now(),
      })
    }
    onProgress?.(i + 1, paths.length)
  }

  return assets
}
