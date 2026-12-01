import * as collab from "@/lib/collab"
import * as gateway from "@/services/collab-gateway"
import type { CollabRole } from "@/types/collab"
import type {
  OpResult,
  PresenceUpdate,
  SessionPresence,
  SessionSnapshot,
} from "@/types/collab-session"
import type { ServiceSchedule } from "@/types/schedule"
import type { ScheduleOp } from "@/types/schedule-ops"

import {
  pushEditNotice,
  setEditingDriver,
  useCollabEditStore,
} from "../collab-edit-store"
import { useScheduleStore } from "../schedule-store"
import { setFollowingOpSink, type FollowingOpRoute } from "../schedule/ops"
import { resourcesFor } from "./resources-sync"

/**
 * The collaborator side of shared editing. Local edits to the session
 * schedule reach the schedule store's following sink ({@link route}), which
 * checks them against the host's broadcast rules and locks, queues them (see
 * `lib/collab/mirror`) and lets the store show them at once. Queued edits go
 * to the host with a sequence number, in order; snapshots acknowledge them,
 * and a refusal rolls the edit back by rebuilding the view without it.
 *
 * Also reports this collaborator's presence: the selected item, and the item
 * whose editor is open (its edit lock request), with a heartbeat that keeps
 * the lock alive.
 */

export interface ClientEditingDeps {
  /** Facts about the joined session (from the session store). */
  getSession: () => {
    joined: boolean
    role: string | null
    sessionScheduleId: string | null
  }
  /** Re-merge the session schedule from {@link currentView}. */
  render: () => void
}

interface ClientEditing {
  deps: ClientEditingDeps
  clientId: string
  /** The host's last snapshot of the shared schedule (host ids). */
  base: ServiceSchedule | null
  pending: collab.PendingEdit[]
  nextSeq: number
  flushTimer: ReturnType<typeof setTimeout> | null
  /** Messages to the host go out strictly in order. */
  outbox: Promise<unknown>
  editingItemId: string | null
  takeOver: boolean
  /** Someone else held the item we're editing, as of the last presence. */
  waitingForLock: boolean
  lastPresenceKey: string
  /** Seqs sent again after a reconnect (the host may already have them). */
  resent: Set<number>
}

let client: ClientEditing | null = null

/** Queue a send behind earlier ones: the host drops edits out of order. */
function enqueue(send: () => Promise<unknown>) {
  if (!client) return
  client.outbox = client.outbox.then(send).catch(() => {})
}

function notify(notice: Parameters<typeof pushEditNotice>[0]) {
  // Called from inside a schedule-store update; don't touch stores there.
  queueMicrotask(() => pushEditNotice(notice))
}

function flush(force = false) {
  if (!client) return
  if (client.flushTimer) clearTimeout(client.flushTimer)
  client.flushTimer = null
  const delay = collab.flushDelay(client.pending, Date.now())
  if (delay === null) return
  if (delay > 0 && !force) {
    scheduleFlush()
    return
  }
  const sent = collab.assignSeqs(client.pending, client.nextSeq)
  client.pending = sent.pending
  client.nextSeq = sent.nextSeq
  const { clientId } = client
  for (const { seq, op } of sent.toSend) {
    // Songs / presentations / themes the item needs travel with it.
    const ids = collab.referencedByOp(op)
    const resources = collab.noResources(ids) ? undefined : resourcesFor(ids)
    enqueue(() =>
      gateway.sendOp({ clientId, seq, op, ...(resources ? { resources } : {}) })
    )
  }
}

function scheduleFlush() {
  if (!client) return
  if (client.flushTimer) clearTimeout(client.flushTimer)
  const delay = collab.flushDelay(client.pending, Date.now())
  client.flushTimer = delay === null ? null : setTimeout(flush, delay)
}

/** This collaborator's client id while a session runs. */
export function clientId(): string | null {
  return client?.clientId ?? null
}

/**
 * After reconnecting: send again every edit the host hasn't acknowledged, in
 * order. Whatever the host already applied it ignores (acks), so nothing is
 * applied twice; edits lost with the old connection get through.
 */
export function resendUnacked() {
  if (!client) return
  const { clientId: id } = client
  for (const p of client.pending) {
    if (p.seq === null) continue
    const seq = p.seq
    client.resent.add(seq)
    enqueue(() => gateway.sendOp({ clientId: id, seq, op: p.op }))
  }
  flush(true)
}

/**
 * Send `message` to the host after every edit made so far — queued ones are
 * flushed first — so a request that depends on an edit (going live with an
 * item just added) never overtakes it.
 */
export function sendAfterEdits(message: () => Promise<unknown>) {
  if (!client) return
  flush(true)
  enqueue(message)
}

/**
 * The schedule store's following sink: what to do with a local edit to the
 * session schedule. Refused here when the rules or a lock clearly forbid it
 * (the host would refuse it anyway); otherwise queued for the host, and
 * shown at once unless it needs the host's approval first.
 */
function route(op: ScheduleOp): FollowingOpRoute {
  if (!client) return "block"
  const session = client.deps.getSession()
  if (
    !session.joined ||
    !client.base ||
    op.type === "addSchedule" ||
    op.scheduleId !== session.sessionScheduleId
  ) {
    return "block"
  }
  const { presence, selfId } = useCollabEditStore.getState()
  const role = (session.role ?? "viewer") as CollabRole
  // Before the first presence arrives, let the host decide.
  const decision = presence
    ? collab.canEditUnder(role, presence.editing)
    : "allow"
  if (decision === "deny") {
    notify({ kind: "blocked", reason: "not-allowed" })
    return "block"
  }
  const lock = presence
    ? collab.lockConflict(
        presence.locks,
        collab.touchedItemIds(op),
        selfId ?? ""
      )
    : null
  if (lock) {
    notify({ kind: "blocked", reason: "locked", holderName: lock.holderName })
    return "block"
  }
  const optimistic = decision === "allow"
  client.pending = collab.queueEdit(
    client.pending,
    collab.retargetOp(op, client.base.id),
    optimistic,
    Date.now()
  )
  scheduleFlush()
  return optimistic ? "apply" : "send"
}

/** The shared schedule as this collaborator should see it (host ids). */
export function currentView(): ServiceSchedule | null {
  return client ? collab.rebase(client.base, client.pending) : null
}

/**
 * A snapshot arrived: it becomes the base, acknowledged edits are dropped,
 * and the rest are replayed on top. Returns the view to merge.
 */
export function receiveSnapshot(
  payload: SessionSnapshot
): ServiceSchedule | null {
  if (!client) return payload.schedule
  client.base = payload.schedule
  const base = client.base
  client.pending = collab
    .acknowledge(client.pending, payload.acks?.[client.clientId])
    // Edits for a schedule the host no longer shares are moot.
    .filter((p) => p.op.type !== "addSchedule" && p.op.scheduleId === base?.id)
  return currentView()
}

function forgetUndoHistory() {
  const id = client?.deps.getSession().sessionScheduleId
  if (!id) return
  // The local history no longer matches what the host has.
  useScheduleStore.setState((s) => {
    if (!(id in s.undoHistory)) return {}
    const { [id]: _gone, ...rest } = s.undoHistory
    return { undoHistory: rest }
  })
}

/** What the host said about one of this collaborator's edits. */
export function receiveOpResult(result: OpResult) {
  if (!client) return
  switch (result.type) {
    case "rejected":
      client.pending = collab.dropSeq(client.pending, result.seq)
      client.deps.render()
      // A resent "add" the host already had (a host restart lost its acks)
      // comes back as a duplicate: it isn't lost, so say nothing.
      if (client.resent.has(result.seq) && result.reason === "invalid") {
        client.resent.delete(result.seq)
        break
      }
      forgetUndoHistory()
      pushEditNotice({
        kind: "rejected",
        reason: result.reason,
        holderName: result.holderName ?? null,
      })
      break
    case "requested":
      client.pending = collab.dropSeq(client.pending, result.seq)
      client.deps.render()
      pushEditNotice({ kind: "requested" })
      break
    case "approved":
      pushEditNotice({ kind: "approved" })
      break
    case "declined":
      pushEditNotice({ kind: "declined", reason: result.reason })
      break
  }
}

/** Tell the host what we're viewing and editing (only when it changed, unless forced). */
export function sendPresence(force = false) {
  if (!client) return
  const session = client.deps.getSession()
  if (!session.joined) return
  const sched = useScheduleStore.getState()
  const update: PresenceUpdate = {
    clientId: client.clientId,
    viewingItemId:
      sched.activeScheduleId === session.sessionScheduleId
        ? sched.selectedItemId
        : null,
    editingItemId: client.editingItemId,
    ...(client.takeOver ? { takeOver: true } : {}),
  }
  const key = JSON.stringify(update)
  if (!force && key === client.lastPresenceKey) return
  client.lastPresenceKey = key
  // A take-over is a one-off request; once granted the lock is ours.
  client.takeOver = false
  enqueue(() => gateway.sendPresence(update))
}

/** The host's presence broadcast. */
export function receivePresence(presence: SessionPresence) {
  if (!client) return
  const { clientId } = client
  const session = client.deps.getSession()
  useCollabEditStore.setState((s) => ({
    presence,
    sharedScheduleId: session.sessionScheduleId,
    canTakeOver: session.role === "cohost",
    presenceIndex: collab.indexPresence(presence, clientId, s.presenceIndex),
  }))
  // The item we're editing just came free: ask for it again now rather than
  // at the next heartbeat.
  const editing = client.editingItemId
  const lock = editing ? collab.lockFor(presence.locks, editing) : undefined
  const heldByOther = !!lock && lock.holderId !== clientId
  if (client.waitingForLock && editing && !lock) sendPresence(true)
  client.waitingForLock = heldByOther
}

/** The host changed this device's role. */
export function roleChanged(role: string | null) {
  useCollabEditStore.setState({ canTakeOver: role === "cohost" })
}

function setEditing(
  scheduleId: string,
  itemId: string | null,
  opts: { takeOver?: boolean }
) {
  if (!client) return
  const shared = scheduleId === client.deps.getSession().sessionScheduleId
  client.editingItemId = shared ? itemId : null
  client.takeOver = shared && itemId !== null && !!opts.takeOver
  sendPresence()
}

/**
 * Start shared editing for a joined (or joining) session. Returns the
 * teardown; queued edits that were never sent are dropped with it.
 */
export function startClientEditing(deps: ClientEditingDeps): () => void {
  client = {
    deps,
    clientId: crypto.randomUUID(),
    base: null,
    pending: [],
    nextSeq: 1,
    flushTimer: null,
    outbox: Promise.resolve(),
    editingItemId: null,
    takeOver: false,
    waitingForLock: false,
    lastPresenceKey: "",
    resent: new Set(),
  }
  useCollabEditStore.setState({ selfId: client.clientId, canTakeOver: false })
  const disposeSink = setFollowingOpSink(route)
  const disposeDriver = setEditingDriver({
    setEditing,
    // A co-host answers through the host, like its other admin actions.
    answerEditRequest: (requestId, approve) =>
      void gateway
        .sendAdminAction({
          type: approve ? "approveEdit" : "declineEdit",
          requestId,
        })
        .catch(() => {}),
  })
  const unsubSchedule = useScheduleStore.subscribe((s, prev) => {
    if (
      s.selectedItemId !== prev.selectedItemId ||
      s.activeScheduleId !== prev.activeScheduleId
    )
      sendPresence()
  })
  const heartbeat = setInterval(
    () => sendPresence(true),
    collab.PRESENCE_HEARTBEAT_MS
  )

  return () => {
    if (client?.flushTimer) clearTimeout(client.flushTimer)
    clearInterval(heartbeat)
    unsubSchedule()
    disposeSink()
    client = null
    disposeDriver()
  }
}
