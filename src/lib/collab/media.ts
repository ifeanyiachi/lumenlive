import {
  collectSurfaceRefs,
  rewriteSurface,
} from "@/lib/schedule-bundle/media-refs"
import type { MediaSyncStatus, SessionResources } from "@/types/collab-session"
import type {
  MediaScheduleItem,
  ScheduleItem,
  ServiceSchedule,
} from "@/types/schedule"
import type { ScheduleOp } from "@/types/schedule-ops"

/**
 * Media sync: a media item added on one machine refers to a file on that
 * machine. The other side fetches the file over the session connection
 * (`crates/collab/src/transfer.rs`: chunked, resumable, deduplicated by
 * SHA-256) and adds it to its own media library under the item's media asset
 * id, so the item plays there unchanged. Until then the item shows its sync
 * progress and the host won't put it live.
 *
 * These helpers decide which items need fetching, what a transfer asks for,
 * and what's allowed to go live.
 */

/** Default largest file the host accepts, in megabytes. */
export const DEFAULT_MEDIA_SYNC_MB = 4096
/** Choices offered in settings (0 = no limit). */
export const MEDIA_SYNC_LIMITS_MB = [512, 1024, 2048, 4096, 8192, 0] as const

/** The largest file, in bytes, `limitMb` allows (Infinity for no limit). */
export function mediaSyncLimitBytes(limitMb: number): number {
  return limitMb > 0 ? limitMb * 1024 * 1024 : Number.POSITIVE_INFINITY
}

function isMedia(item: ScheduleItem): item is MediaScheduleItem {
  return item.type === "media"
}

export function mediaItems(
  schedule: ServiceSchedule | null | undefined
): MediaScheduleItem[] {
  return schedule?.items.filter(isMedia) ?? []
}

/** Media items an op adds, or whose file it changes. */
export function mediaItemsInOp(
  op: ScheduleOp,
  schedulesAfter: readonly ServiceSchedule[]
): MediaScheduleItem[] {
  switch (op.type) {
    case "appendItem":
    case "insertItem":
      return isMedia(op.item) ? [op.item] : []
    case "updateItem": {
      if (!("mediaAssetId" in op.patch)) return []
      const item = schedulesAfter
        .find((sc) => sc.id === op.scheduleId)
        ?.items.find((i) => i.id === op.itemId)
      return item && isMedia(item) ? [item] : []
    }
    default:
      return []
  }
}

/**
 * What a transfer asks for: a media-library asset by id (media items), or a
 * file by the path the *sending* machine knows it under (images and videos
 * baked into slides and themes as asset URLs).
 */
export type FileKey =
  | { kind: "asset"; mediaAssetId: string }
  | { kind: "path"; path: string }
  /** A file a collaborator offered to the host's shared folder. */
  | { kind: "upload"; uploadId: string }

const MAX_PATH_LENGTH = 4096

/** The wire form of a key. */
export function fileKeyWire(key: FileKey): unknown {
  switch (key.kind) {
    case "asset":
      return { mediaAssetId: key.mediaAssetId }
    case "path":
      return { path: key.path }
    case "upload":
      return { uploadId: key.uploadId }
  }
}

export function parseFileKey(raw: unknown): FileKey | null {
  if (typeof raw !== "object" || raw === null) return null
  const { mediaAssetId, path, uploadId } = raw as Record<string, unknown>
  if (typeof mediaAssetId === "string") {
    return mediaAssetId !== "" && mediaAssetId.length <= 200
      ? { kind: "asset", mediaAssetId }
      : null
  }
  if (typeof path === "string") {
    return path !== "" && path.length <= MAX_PATH_LENGTH
      ? { kind: "path", path }
      : null
  }
  if (typeof uploadId === "string") {
    return /^[\w-]{8,64}$/.test(uploadId) ? { kind: "upload", uploadId } : null
  }
  return null
}

/** Where a key's sync status is kept. */
export function statusKey(key: FileKey): string {
  switch (key.kind) {
    case "asset":
      return key.mediaAssetId
    case "path":
      return `path:${key.path}`
    case "upload":
      return `upload:${key.uploadId}`
  }
}

const DEFAULT_EXT = { image: "png", video: "mp4", audio: "mp3" } as const

/** File extension to store a received file under (players need one). */
export function mediaExt(
  name: string,
  mediaType: MediaScheduleItem["cachedMediaType"]
): string {
  const match = /\.([a-z0-9]{1,8})$/i.exec(name)
  if (match) return match[1]!.toLowerCase()
  return DEFAULT_EXT[mediaType ?? "video"]
}

/** Every file the shared schedule needs, as this machine refers to it. */
export interface SharedFiles {
  /** Media items' asset ids. */
  assetIds: Set<string>
  /** Local paths baked into the slides / themes the items use. */
  paths: Set<string>
}

/**
 * The files this machine may serve for the shared schedule: its media items,
 * and the files inside the presentations and custom themes its items use
 * (from this machine's own copies of them).
 */
export function sharedFiles(
  shared: ServiceSchedule | null | undefined,
  resources: SessionResources
): SharedFiles {
  const files: SharedFiles = { assetIds: new Set(), paths: new Set() }
  for (const item of mediaItems(shared)) files.assetIds.add(item.mediaAssetId)
  for (const path of resourceFilePaths(resources)) files.paths.add(path)
  return files
}

/** Local files baked into resources' slides and themes. */
export function resourceFilePaths(resources: SessionResources): string[] {
  const paths = new Set<string>()
  const surfaces = [
    ...resources.presentations.flatMap((p) => p.slides),
    ...resources.themes,
  ]
  for (const surface of surfaces) {
    for (const path of collectSurfaceRefs(surface).localPaths) paths.add(path)
  }
  return [...paths]
}

/**
 * The local file a peer may have for `key`, or null. Only what the shared
 * schedule needs is ever served — never whatever a peer asks about — and an
 * asset's path always comes from this machine's own library or item.
 */
export function servableFile(
  key: FileKey,
  shared: ServiceSchedule | null | undefined,
  files: SharedFiles,
  libraryPath: (mediaAssetId: string) => string | undefined
): string | null {
  // Offered uploads are served from the sender's own list, never from here.
  if (key.kind === "upload") return null
  if (key.kind === "path") return files.paths.has(key.path) ? key.path : null
  if (!files.assetIds.has(key.mediaAssetId)) return null
  const item = mediaItems(shared).find(
    (i) => i.mediaAssetId === key.mediaAssetId
  )
  return libraryPath(key.mediaAssetId) ?? item?.cachedFilePath ?? null
}

/**
 * Point resources' slides and themes at files received from the peer
 * (`pathRemap`: the peer's path → where it landed here). References to files
 * not (yet) received are left as they are.
 */
export function rewriteResourceFiles(
  resources: SessionResources,
  pathRemap: Map<string, string>,
  toAssetUrl: (path: string) => string
): SessionResources {
  const ctx = { assetIdRemap: new Map<string, string>(), pathRemap, toAssetUrl }
  return {
    songs: resources.songs,
    presentations: resources.presentations.map((p) => ({
      ...p,
      slides: p.slides.map((slide) => rewriteSurface(slide, ctx)),
    })),
    themes: resources.themes.map((t) => rewriteSurface(t, ctx)),
  }
}

/** Not ready to go live: still copying, or it failed. Null when fine. */
export function syncBlock(
  status: MediaSyncStatus | undefined
): MediaSyncStatus | null {
  return status && status.state !== "ready" ? status : null
}

/** Progress as a whole percentage (0 when the size isn't known yet). */
export function syncPercent(status: MediaSyncStatus): number {
  return status.size > 0
    ? Math.min(100, Math.floor((status.received / status.size) * 100))
    : 0
}
