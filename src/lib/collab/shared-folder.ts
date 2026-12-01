import type { DeviceRecord } from "@/types/collab"
import type {
  CatalogFile,
  SharedCatalog,
  SharedFolderFile,
  SharedMediaType,
  SharedThumb,
  UploadRequest,
} from "@/types/collab-session"
import type { MediaScheduleItem, ScheduleItem } from "@/types/schedule"
import type { ScheduleOp } from "@/types/schedule-ops"

/**
 * The host's shared folder: one folder on the host (by default its media
 * library folder) that everyone in the session can browse, add to the
 * schedule from, and send files to (with the host's approval).
 *
 * The host publishes a *catalog* — names, types, sizes, never its paths —
 * and resolves a catalog file to its own path only when an item refers to
 * it, so a shared-folder item plays on the host with no transfer at all.
 * Collaborators fetch a copy only when they need one (media sync). Nothing
 * outside the folder's catalog is reachable this way.
 */

const MEDIA_TYPES: readonly SharedMediaType[] = ["image", "video", "audio"]
const MAX_NAME_LENGTH = 255
const MAX_CATALOG_FILES = 2000

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

const EXT_TYPES: Record<string, SharedMediaType> = {
  png: "image",
  jpg: "image",
  jpeg: "image",
  webp: "image",
  gif: "image",
  bmp: "image",
  svg: "image",
  mp4: "video",
  webm: "video",
  mov: "video",
  avi: "video",
  mkv: "video",
  mp3: "audio",
  wav: "audio",
  ogg: "audio",
  flac: "audio",
  aac: "audio",
  m4a: "audio",
  wma: "audio",
}

/** The media type a file name suggests, or null when it isn't media. */
export function mediaTypeOfName(name: string): SharedMediaType | null {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase()
  return ext ? (EXT_TYPES[ext] ?? null) : null
}

/** The last segment of a path, for display. */
export function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path
}

/** What collaborators see of the folder: no paths. */
export function toCatalog(
  folderPath: string,
  files: readonly SharedFolderFile[]
): SharedCatalog {
  return {
    folderName: baseName(folderPath),
    files: files
      .map(({ rel, name, size, mediaType, modifiedMs }) => ({
        rel,
        name,
        size,
        mediaType,
        modifiedMs,
      }))
      .sort((a, b) => a.rel.localeCompare(b.rel)),
  }
}

/** A catalog from the network; malformed entries are dropped. */
export function parseCatalog(raw: unknown): SharedCatalog {
  if (!isRecord(raw)) return { folderName: "", files: [] }
  const files: CatalogFile[] = []
  if (Array.isArray(raw.files)) {
    for (const f of raw.files.slice(0, MAX_CATALOG_FILES)) {
      if (!isRecord(f)) continue
      const { rel, name, size, mediaType, modifiedMs } = f
      if (typeof rel !== "string" || rel === "" || rel.length > 4096) continue
      if (typeof name !== "string" || name.length > MAX_NAME_LENGTH) continue
      if (typeof size !== "number" || !(size >= 0)) continue
      if (!MEDIA_TYPES.includes(mediaType as SharedMediaType)) continue
      files.push({
        rel,
        name,
        size,
        mediaType: mediaType as SharedMediaType,
        modifiedMs: typeof modifiedMs === "number" ? modifiedMs : 0,
      })
    }
  }
  return {
    folderName: typeof raw.folderName === "string" ? raw.folderName : "",
    files,
  }
}

/** Validate a file a collaborator offers; malformed offers are `null`. */
export function parseUploadRequest(raw: unknown): UploadRequest | null {
  if (!isRecord(raw)) return null
  const { clientId, uploadId, name, size, mediaType } = raw
  if (typeof clientId !== "string" || clientId === "" || clientId.length > 200)
    return null
  if (typeof uploadId !== "string" || !/^[\w-]{8,64}$/.test(uploadId))
    return null
  if (typeof name !== "string" || name.trim() === "") return null
  if (name.length > MAX_NAME_LENGTH) return null
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0)
    return null
  if (!MEDIA_TYPES.includes(mediaType as SharedMediaType)) return null
  return {
    clientId,
    uploadId,
    name: name.trim(),
    size,
    mediaType: mediaType as SharedMediaType,
  }
}

/** Viewers only watch; blocked devices do nothing. */
export function mayUpload(device: DeviceRecord | undefined): boolean {
  return !!device && !device.blocked && device.role !== "viewer"
}

/** A schedule item for a file in the host's shared folder. */
export function sharedMediaItem(
  file: CatalogFile,
  ids: { id: string; mediaAssetId: string }
): MediaScheduleItem {
  return {
    id: ids.id,
    type: "media",
    label: file.name.replace(/\.[^.]+$/, "") || file.name,
    order: 0,
    mediaAssetId: ids.mediaAssetId,
    sharedFile: file.rel,
    cachedMediaType: file.mediaType,
  }
}

function resolveItem(
  item: ScheduleItem,
  lookup: (rel: string) => SharedFolderFile | undefined
): ScheduleItem | null {
  if (item.type !== "media" || item.sharedFile === undefined) return item
  const file = lookup(item.sharedFile)
  if (!file) return null
  return { ...item, cachedFilePath: file.path, cachedMediaType: file.mediaType }
}

/**
 * On the host: point shared-folder items at the host's own files, so they
 * play without a transfer. `null` when an item names a file that isn't in
 * the folder (the edit is refused). Other ops are returned unchanged.
 */
export function resolveSharedOp(
  op: ScheduleOp,
  lookup: (rel: string) => SharedFolderFile | undefined
): ScheduleOp | null {
  switch (op.type) {
    case "appendItem":
    case "insertItem": {
      const item = resolveItem(op.item, lookup)
      return item ? (item === op.item ? op : { ...op, item }) : null
    }
    case "updateItem": {
      const rel = (op.patch as Partial<MediaScheduleItem>).sharedFile
      if (typeof rel !== "string") return op
      const file = lookup(rel)
      return file
        ? {
            ...op,
            patch: {
              ...op.patch,
              cachedFilePath: file.path,
              cachedMediaType: file.mediaType,
            } as Partial<ScheduleItem>,
          }
        : null
    }
    default:
      return op
  }
}

// ── Previews ──

/** A collaborator asks for at most this many previews at a time. */
export const THUMBS_PER_REQUEST = 12

/** The longest side of a preview, in pixels. */
export const THUMB_SIZE = 240

/** Where a file's preview is kept: a new version of the file is a new key. */
export function thumbKey(rel: string, modifiedMs: number): string {
  return `${modifiedMs}:${rel}`
}

/** The files asked for, deduped and capped; null when it isn't a request. */
export function parseThumbsRequest(raw: unknown): string[] | null {
  if (!isRecord(raw) || !Array.isArray(raw.rels)) return null
  const rels = raw.rels.filter(
    (r): r is string => typeof r === "string" && r.length > 0 && r.length <= 512
  )
  return [...new Set(rels)].slice(0, THUMBS_PER_REQUEST)
}

/** The host's previews; malformed entries (and non-image URLs) dropped. */
export function parseThumbsResult(raw: unknown): SharedThumb[] {
  if (!isRecord(raw) || !Array.isArray(raw.thumbs)) return []
  return raw.thumbs.flatMap((t): SharedThumb[] => {
    if (
      !isRecord(t) ||
      typeof t.rel !== "string" ||
      typeof t.modifiedMs !== "number"
    )
      return []
    const dataUrl =
      typeof t.dataUrl === "string" && t.dataUrl.startsWith("data:image/")
        ? t.dataUrl
        : null
    return [{ rel: t.rel, modifiedMs: t.modifiedMs, dataUrl }]
  })
}

/**
 * Which of `files` to ask the host for, in requests of
 * {@link THUMBS_PER_REQUEST}: those with no preview yet and none on the way.
 */
export function thumbRequests(
  files: readonly CatalogFile[],
  known: (key: string) => boolean
): string[][] {
  const wanted = files
    .filter((f) => !known(thumbKey(f.rel, f.modifiedMs)))
    .map((f) => f.rel)
  const batches: string[][] = []
  for (let i = 0; i < wanted.length; i += THUMBS_PER_REQUEST)
    batches.push(wanted.slice(i, i + THUMBS_PER_REQUEST))
  return batches
}
