import { create } from "zustand"

import type { MediaSyncStatus } from "@/types/collab-session"

/**
 * Media sync as the UI sees it: the copy status of each media asset this
 * machine is fetching (by media asset id), and the last "can't go live yet"
 * notice. Written by `stores/collab/media-sync`.
 */
interface CollabMediaState {
  status: Record<string, MediaSyncStatus>
  /** A media item was refused going live because its file isn't here yet. */
  blocked: { id: number; label: string; status: MediaSyncStatus } | null
}

export const useCollabMediaStore = create<CollabMediaState>(() => ({
  status: {},
  blocked: null,
}))

let counter = 0

export function setMediaStatus(assetId: string, status: MediaSyncStatus) {
  useCollabMediaStore.setState((s) => ({
    status: { ...s.status, [assetId]: status },
  }))
}

export function notifyMediaBlocked(label: string, status: MediaSyncStatus) {
  useCollabMediaStore.setState({
    blocked: { id: ++counter, label, status },
  })
}

export function resetMediaStatus() {
  useCollabMediaStore.setState({ status: {}, blocked: null })
}
