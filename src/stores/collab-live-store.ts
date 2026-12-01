import { create } from "zustand"

import type {
  ActivityEntry,
  GoLiveRequest,
  LiveRefusal,
  LiveSummary,
} from "@/types/collab-session"

/**
 * Going live together, as the UI sees it. Host: go-live requests waiting for
 * an answer, the activity log, and the last collaborator push it can undo.
 * Collaborator: what became of its own requests. Written by the running
 * host or collaborator driver (`stores/collab/host-live`, `client-live`);
 * the two actions are forwarded to it.
 */

/** Something to tell a collaborator about its go-live requests. */
export type LiveNotice = { id: number } & (
  | { kind: "applied"; urgent: boolean }
  | { kind: "requested" }
  | { kind: "approved" }
  | { kind: "denied"; reason: LiveRefusal }
  /** Refused here without asking the host. */
  | { kind: "blocked"; reason: "not-on-schedule" | "host-owns-output" }
)

/** Host: a collaborator's push the host should hear about (urgent push). */
export interface PushNotice {
  id: number
  entryId: string
  name: string
  summary: LiveSummary
}

export interface LiveDriver {
  answerLiveRequest: (requestId: string, approve: boolean) => void
  undoLastPush: () => void
}

interface CollabLiveState {
  liveRequests: GoLiveRequest[]
  activity: ActivityEntry[]
  /**
   * The last collaborator push, while it can still be undone (cleared once
   * the host changes the output itself, or undoes it).
   */
  lastPush: { entryId: string; name: string; summary: LiveSummary } | null
  pushNotice: PushNotice | null
  /** Collaborator: a request waiting for the host's answer. */
  waiting: { ref: number; requestId: string } | null
  notice: LiveNotice | null

  answerLiveRequest: (requestId: string, approve: boolean) => void
  undoLastPush: () => void
}

let driver: LiveDriver | null = null
let counter = 0

/** Register the running driver; the disposer clears all live state. */
export function setLiveDriver(next: LiveDriver): () => void {
  driver = next
  return () => {
    if (driver !== next) return
    driver = null
    useCollabLiveStore.setState(INITIAL)
  }
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never

export function pushLiveNotice(notice: DistributiveOmit<LiveNotice, "id">) {
  useCollabLiveStore.setState({
    notice: { ...notice, id: ++counter } as LiveNotice,
  })
}

export function pushPushNotice(notice: Omit<PushNotice, "id">) {
  useCollabLiveStore.setState({ pushNotice: { ...notice, id: ++counter } })
}

const INITIAL = {
  liveRequests: [],
  activity: [],
  lastPush: null,
  pushNotice: null,
  waiting: null,
  notice: null,
} satisfies Partial<CollabLiveState>

export const useCollabLiveStore = create<CollabLiveState>(() => ({
  ...INITIAL,
  answerLiveRequest: (requestId, approve) =>
    driver?.answerLiveRequest(requestId, approve),
  undoLastPush: () => driver?.undoLastPush(),
}))
