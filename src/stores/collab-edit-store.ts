import { create } from "zustand"

import type { ItemPresence } from "@/lib/collab/presence"
import type {
  EditRequest,
  OpRejection,
  OpResult,
  SessionPresence,
} from "@/types/collab-session"

/**
 * Shared editing state the UI reads: presence (avatars on schedule rows),
 * item edit locks, edit requests waiting for the host, and feedback about a
 * collaborator's own edits. Kept apart from the session store so presence
 * updates only wake the components that show presence.
 *
 * Written by the host or collaborator editing driver (`stores/collab/*`),
 * whichever is running; the two actions are forwarded to that driver.
 */

/** Something to tell a collaborator about their edits (shown as a toast). */
export type EditNotice = { id: number } &
  /** Refused on this machine before it was sent. */
  (
    | { kind: "blocked"; reason: OpRejection; holderName?: string | null }
    /** Refused by the host; the change was rolled back. */
    | { kind: "rejected"; reason: OpRejection; holderName?: string | null }
    /** Sent to the host for approval. */
    | { kind: "requested" }
    | { kind: "approved" }
    | {
        kind: "declined"
        reason: Extract<OpResult, { type: "declined" }>["reason"]
      }
  )

/** What the running host or collaborator does with the two actions below. */
export interface EditingDriver {
  setEditing: (
    scheduleId: string,
    itemId: string | null,
    opts: { takeOver?: boolean }
  ) => void
  answerEditRequest: (requestId: string, approve: boolean) => void
}

interface CollabEditState {
  /**
   * The shared schedule's id *on this machine* (the host's active schedule,
   * or a collaborator's session copy), or null outside a session. Presence
   * and locks only apply to that schedule.
   */
  sharedScheduleId: string | null
  /** This machine's participant id (`"host"` or its collaborator client id). */
  selfId: string | null
  /** May take over someone else's edit lock (the host and co-hosts). */
  canTakeOver: boolean
  presence: SessionPresence | null
  /** Presence by item id, for schedule rows (see `indexPresence`). */
  presenceIndex: Record<string, ItemPresence>
  /** Host: collaborators' edits waiting for an answer. */
  editRequests: EditRequest[]
  notice: EditNotice | null

  /**
   * Open (`itemId`) or close (`null`) the editor for an item: takes or
   * releases this machine's edit lock when the item is in the shared
   * schedule. `takeOver` takes it from whoever holds it (host / co-host).
   */
  setEditing: (
    scheduleId: string,
    itemId: string | null,
    opts?: { takeOver?: boolean }
  ) => void
  /** Host (or co-host, relayed): approve or decline an edit request. */
  answerEditRequest: (requestId: string, approve: boolean) => void
}

let driver: EditingDriver | null = null
let noticeId = 0

/**
 * Register the running host's or collaborator's driver. The returned disposer
 * unregisters it (if still current) and clears all editing state.
 */
export function setEditingDriver(next: EditingDriver): () => void {
  driver = next
  return () => {
    if (driver !== next) return
    driver = null
    useCollabEditStore.setState(INITIAL)
  }
}

/** Show `notice` to the user (each call is a new notice, even if equal). */
export function pushEditNotice(notice: DistributiveOmit<EditNotice, "id">) {
  useCollabEditStore.setState({
    notice: { ...notice, id: ++noticeId } as EditNotice,
  })
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never

const INITIAL = {
  sharedScheduleId: null,
  selfId: null,
  canTakeOver: false,
  presence: null,
  presenceIndex: {},
  editRequests: [],
  notice: null,
} satisfies Partial<CollabEditState>

export const useCollabEditStore = create<CollabEditState>(() => ({
  ...INITIAL,
  setEditing: (scheduleId, itemId, opts = {}) =>
    driver?.setEditing(scheduleId, itemId, opts),
  answerEditRequest: (requestId, approve) =>
    driver?.answerEditRequest(requestId, approve),
}))

/**
 * Who else holds the edit lock on `itemId` in `scheduleId`, or null when
 * nobody else does (free, mine, or not a shared schedule).
 */
export function lockHolderName(
  s: Pick<CollabEditState, "sharedScheduleId" | "selfId" | "presence">,
  scheduleId: string,
  itemId: string
): string | null {
  if (!s.presence || s.sharedScheduleId !== scheduleId) return null
  const lock = s.presence.locks.find((l) => l.itemId === itemId)
  return lock && lock.holderId !== s.selfId ? lock.holderName : null
}
