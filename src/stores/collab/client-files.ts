import * as collab from "@/lib/collab"
import * as gateway from "@/services/collab-gateway"
import type { CatalogFile, UploadResult } from "@/types/collab-session"

import {
  pushUploadNotice,
  resetCollabFiles,
  useCollabFilesStore,
} from "../collab-files-store"
import { useScheduleStore } from "../schedule-store"
import * as clientEditing from "./client-editing"

/**
 * The collaborator side of the host's shared folder: the catalog the host
 * publishes, adding a file from it to the shared schedule (the host plays its
 * own copy; this machine fetches one only when it needs it), and offering a
 * file of ours for the folder.
 *
 * Only files this machine offered can be pulled by the host as uploads: they
 * are registered here by upload id, and nothing else is served that way.
 */

/** uploadId → the local file we offered (and its name, for notices). */
const offered = new Map<string, { path: string; name: string }>()

export function receiveCatalog(raw: unknown) {
  useCollabFilesStore.setState({ catalog: collab.parseCatalog(raw) })
}

/** The local file for an upload the host is pulling, if we offered it. */
export function uploadPath(uploadId: string): string | null {
  return offered.get(uploadId)?.path ?? null
}

/** Add a shared-folder file to the end of the shared schedule. */
export function addSharedFile(file: CatalogFile, sessionScheduleId: string) {
  useScheduleStore.getState().addItem(
    sessionScheduleId,
    collab.sharedMediaItem(file, {
      id: crypto.randomUUID(),
      mediaAssetId: crypto.randomUUID(),
    }),
    { dedupe: false }
  )
}

/** Pick a media file and offer it to the host's shared folder. */
export async function sendFileToHost(): Promise<void> {
  const clientId = clientEditing.clientId()
  if (!clientId) return
  const path = await gateway.pickFileToSend()
  if (!path) return
  const name = collab.baseName(path)
  const mediaType = collab.mediaTypeOfName(name)
  const size = await gateway.fileSize(path)
  if (!mediaType || size === null) {
    pushUploadNotice({ kind: "declined", name, reason: "failed" })
    return
  }
  const uploadId = crypto.randomUUID()
  offered.set(uploadId, { path, name })
  clientEditing.sendAfterEdits(() =>
    gateway.sendUpload({ clientId, uploadId, name, size, mediaType })
  )
}

export function receiveUploadResult(result: UploadResult) {
  const name = offered.get(result.uploadId)?.name ?? ""
  switch (result.type) {
    case "uploadRequested":
      pushUploadNotice({ kind: "sent", name })
      break
    case "uploadDone":
      offered.delete(result.uploadId)
      pushUploadNotice({ kind: "done", name })
      break
    case "uploadDeclined":
      offered.delete(result.uploadId)
      pushUploadNotice({ kind: "declined", name, reason: result.reason })
      break
  }
}

/** Previews asked for and not yet answered, by thumbKey. */
const thumbsAsked = new Set<string>()

/**
 * Ask the host for previews of these catalog files (the ones on screen),
 * skipping any we have or have already asked for.
 */
export function requestThumbs(files: readonly CatalogFile[]) {
  const { thumbs } = useCollabFilesStore.getState()
  const batches = collab.thumbRequests(
    files,
    (key) => key in thumbs || thumbsAsked.has(key)
  )
  if (batches.length === 0) return
  const byRel = new Map(files.map((f) => [f.rel, f]))
  for (const rels of batches) {
    for (const rel of rels) {
      const f = byRel.get(rel)
      if (f) thumbsAsked.add(collab.thumbKey(f.rel, f.modifiedMs))
    }
    void gateway.sendThumbs({ rels }).catch(() => {})
  }
}

let thumbQueue: CatalogFile[] = []
let thumbTimer: ReturnType<typeof setTimeout> | null = null

/**
 * A catalog file scrolled into view: ask for its preview along with the
 * others that came into view at about the same time (one request, not one
 * per card).
 */
export function wantThumb(file: CatalogFile) {
  thumbQueue.push(file)
  thumbTimer ??= setTimeout(() => {
    const files = thumbQueue
    thumbQueue = []
    thumbTimer = null
    requestThumbs(files)
  }, 50)
}

export function receiveThumbs(raw: unknown) {
  const received = collab.parseThumbsResult(raw)
  if (received.length === 0) return
  const next: Record<string, string | null> = {}
  for (const t of received) {
    const key = collab.thumbKey(t.rel, t.modifiedMs)
    thumbsAsked.delete(key)
    next[key] = t.dataUrl
  }
  useCollabFilesStore.setState((s) => ({ thumbs: { ...s.thumbs, ...next } }))
}

/** The session ended: forget the catalog and our offers. */
export function resetClientFiles() {
  offered.clear()
  thumbsAsked.clear()
  thumbQueue = []
  if (thumbTimer) clearTimeout(thumbTimer)
  thumbTimer = null
  resetCollabFiles()
}
