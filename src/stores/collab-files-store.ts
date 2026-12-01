import { create } from "zustand"

import type {
  PendingUpload,
  SharedCatalog,
  UploadRefusal,
} from "@/types/collab-session"

/**
 * The host's shared folder, as the UI sees it. Host: the folder being shared
 * and files collaborators offered, waiting for an answer. Collaborator: the
 * host's catalog, and what became of files it sent. Written by
 * `stores/collab/host-folder` and `client-files`.
 */

export type UploadNotice = { id: number; name: string } & (
  | { kind: "sent" }
  | { kind: "done" }
  | { kind: "declined"; reason: UploadRefusal }
)

interface CollabFilesState {
  /** Host: the folder being shared and how many media files it holds. */
  hostFolder: { path: string; count: number } | null
  /** Host: offered files waiting for an answer. */
  pendingUploads: PendingUpload[]
  /** Collaborator: what's in the host's shared folder. */
  catalog: SharedCatalog | null
  /** Collaborator: the latest news about a file it sent. */
  uploadNotice: UploadNotice | null
  /** Collaborator: previews of catalog files, by `thumbKey` (null: none). */
  thumbs: Record<string, string | null>
}

export const useCollabFilesStore = create<CollabFilesState>(() => ({
  hostFolder: null,
  pendingUploads: [],
  catalog: null,
  uploadNotice: null,
  thumbs: {},
}))

let counter = 0

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never

export function pushUploadNotice(notice: DistributiveOmit<UploadNotice, "id">) {
  useCollabFilesStore.setState({
    uploadNotice: { ...notice, id: ++counter } as UploadNotice,
  })
}

export function resetCollabFiles() {
  useCollabFilesStore.setState({
    hostFolder: null,
    pendingUploads: [],
    catalog: null,
    uploadNotice: null,
    thumbs: {},
  })
}
