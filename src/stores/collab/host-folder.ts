import * as collab from "@/lib/collab"
import * as gateway from "@/services/collab-gateway"
import { resolveMediaLibraryPath } from "@/services/media-library-gateway"
import { videoThumbnail } from "@/services/video-thumbnail"
import type {
  PeerInfo,
  SharedFolderFile,
  SharedThumb,
  UploadRefusal,
  UploadResult,
} from "@/types/collab-session"

import { resetCollabFiles, useCollabFilesStore } from "../collab-files-store"
import { useCollabStore } from "../collab-store"
import { bind } from "./host-editing"
import { ensureFile } from "./media-sync"

/**
 * The host side of the shared folder (`lib/collab/shared-folder`). While
 * hosting, the folder is listed every so often and its catalog published;
 * a collaborator's shared-folder item is resolved to the host's own file
 * (so it plays with no transfer), and a file a collaborator offers is
 * pulled — once the host approves — and saved into the folder under its own
 * name, where everyone can then see it. Collaborators ask for previews of
 * the files they're looking at; the host makes them (images in Rust, video
 * stills in the webview) and keeps the latest few hundred.
 */

/** Re-list the folder this often (no file watcher: it's cheap and simple). */
const REFRESH_MS = 30_000

/** Previews kept (each a few KB), oldest dropped first. */
const MAX_THUMBS = 500

interface HostFolder {
  folder: string | null
  byRel: Map<string, SharedFolderFile>
  lastKey: string
  /** thumbKey → preview (null: none to be had). */
  thumbs: Map<string, string | null>
  /** Previews are made one at a time, in the order they were asked for. */
  thumbQueue: Promise<void>
}

let host: HostFolder | null = null

function send(connId: string, result: UploadResult) {
  void gateway.sendOpResult(connId, result).catch(() => false)
}

/** The host's own file for a shared-folder path, if it's in the folder. */
export function lookup(rel: string): SharedFolderFile | undefined {
  return host?.byRel.get(rel)
}

async function folderPath(): Promise<string | null> {
  return (
    useCollabStore.getState().sharedFolder ?? (await resolveMediaLibraryPath())
  )
}

/** List the folder again and publish the catalog if it changed. */
export async function refresh() {
  if (!host) return
  const folder = await folderPath()
  const files = folder
    ? await gateway.listSharedFolder(folder).catch(() => [])
    : []
  if (!host) return
  host.folder = folder
  host.byRel = new Map(files.map((f) => [f.rel, f]))
  useCollabFilesStore.setState({
    hostFolder: folder ? { path: folder, count: files.length } : null,
  })
  const catalog = collab.toCatalog(folder ?? "", files)
  const key = JSON.stringify(catalog)
  if (key === host.lastKey) return
  host.lastKey = key
  void gateway.publishCatalog(catalog).catch(() => {})
}

function makeThumb(file: SharedFolderFile): Promise<string | null> {
  if (file.mediaType === "image")
    return gateway
      .imageThumbnail(file.path, collab.THUMB_SIZE)
      .catch(() => null)
  if (file.mediaType === "video")
    return videoThumbnail(file.path, collab.THUMB_SIZE)
  return Promise.resolve(null)
}

async function thumbFor(
  cache: Map<string, string | null>,
  file: SharedFolderFile
): Promise<string | null> {
  const key = collab.thumbKey(file.rel, file.modifiedMs)
  const known = cache.get(key)
  if (known !== undefined) return known
  const dataUrl = await makeThumb(file)
  cache.set(key, dataUrl)
  const oldest = cache.keys().next()
  if (cache.size > MAX_THUMBS && !oldest.done) cache.delete(oldest.value)
  return dataUrl
}

/**
 * A collaborator wants previews of some shared-folder files. Files that
 * aren't in the folder are left out of the answer.
 */
export function handleThumbsRequest(peer: PeerInfo, raw: unknown) {
  const current = host
  if (!current) return
  const rels = collab.parseThumbsRequest(raw)
  if (!rels?.length) return
  const files = rels.flatMap((rel) => current.byRel.get(rel) ?? [])
  current.thumbQueue = current.thumbQueue
    .then(async () => {
      const thumbs: SharedThumb[] = []
      for (const file of files) {
        if (host !== current) return
        thumbs.push({
          rel: file.rel,
          modifiedMs: file.modifiedMs,
          dataUrl: await thumbFor(current.thumbs, file),
        })
      }
      await gateway.sendOpResult(peer.connId, { type: "thumbs", thumbs })
    })
    .catch(() => {})
}

/** A collaborator offers a file for the shared folder. */
export function handleUploadRequest(peer: PeerInfo, raw: unknown) {
  if (!host) return
  const req = collab.parseUploadRequest(raw)
  if (!req || !bind(peer.connId, req.clientId, peer.deviceId)) return
  const decline = (reason: UploadRefusal) =>
    send(peer.connId, {
      type: "uploadDeclined",
      uploadId: req.uploadId,
      reason,
    })
  const { policy } = useCollabStore.getState()
  if (!collab.mayUpload(collab.findDevice(policy, peer.deviceId))) {
    decline("not-allowed")
    return
  }
  if (req.size > collab.mediaSyncLimitBytes(policy.mediaSyncMaxMb)) {
    decline("too-large")
    return
  }
  useCollabFilesStore.setState((s) => ({
    pendingUploads: [
      ...s.pendingUploads.filter((u) => u.uploadId !== req.uploadId),
      {
        uploadId: req.uploadId,
        connId: peer.connId,
        deviceId: peer.deviceId,
        fromName: collab.participantName(peer.userName, peer.deviceName),
        name: req.name,
        size: req.size,
        mediaType: req.mediaType,
        createdAt: Date.now(),
      },
    ],
  }))
  send(peer.connId, { type: "uploadRequested", uploadId: req.uploadId })
}

/** Accept (pull the file into the folder) or decline an offered file. */
export function answerUpload(uploadId: string, approve: boolean) {
  if (!host) return
  const upload = useCollabFilesStore
    .getState()
    .pendingUploads.find((u) => u.uploadId === uploadId)
  if (!upload) return
  useCollabFilesStore.setState((s) => ({
    pendingUploads: s.pendingUploads.filter((u) => u.uploadId !== uploadId),
  }))
  const decline = (reason: UploadRefusal) =>
    send(upload.connId, { type: "uploadDeclined", uploadId, reason })
  if (!approve) {
    decline("declined")
    return
  }
  ensureFile({ kind: "upload", uploadId }, [upload.connId], {
    label: upload.name,
    mediaType: upload.mediaType,
    onDone: (received) => {
      void (async () => {
        const folder = host?.folder ?? (await folderPath())
        if (!folder) {
          decline("failed")
          return
        }
        try {
          const saved = await gateway.saveToSharedFolder(
            received,
            folder,
            upload.name
          )
          await refresh()
          const rel = [...(host?.byRel.values() ?? [])].find(
            (f) => f.path === saved
          )?.rel
          send(upload.connId, {
            type: "uploadDone",
            uploadId,
            rel: rel ?? collab.baseName(saved),
          })
        } catch {
          decline("failed")
        }
      })()
    },
    onFail: (state) => decline(state === "too-large" ? "too-large" : "failed"),
  })
}

/** A connection ended: its offers go with it. */
export function peerLeft(connId: string) {
  useCollabFilesStore.setState((s) => ({
    pendingUploads: s.pendingUploads.filter((u) => u.connId !== connId),
  }))
}

/** Start sharing the folder. Returns the teardown. */
export function startHostFolder(): () => void {
  host = {
    folder: null,
    byRel: new Map(),
    lastKey: "",
    thumbs: new Map(),
    thumbQueue: Promise.resolve(),
  }
  void refresh()
  const timer = setInterval(() => void refresh(), REFRESH_MS)
  const unsub = useCollabStore.subscribe((s, prev) => {
    if (s.sharedFolder !== prev.sharedFolder) void refresh()
  })
  return () => {
    clearInterval(timer)
    unsub()
    host = null
    resetCollabFiles()
  }
}
