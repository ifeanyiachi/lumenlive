import * as collab from "@/lib/collab"
import * as gateway from "@/services/collab-gateway"
import type {
  EditRequest,
  SessionResources,
  ItemLock,
  OpRequest,
  OpResult,
  Participant,
  PeerInfo,
  PeerMessageEvent,
  PresenceUpdate,
  SessionPresence,
} from "@/types/collab-session"
import type { ScheduleOp } from "@/types/schedule-ops"

import { useAuthStore } from "../auth-store"
import { useBroadcastStore } from "../broadcast-store"
import { setEditingDriver, useCollabEditStore } from "../collab-edit-store"
import { useCollabStore } from "../collab-store"
import { useScheduleStore } from "../schedule-store"
import { applyExternalOp } from "../schedule/ops"
import { useCollabMediaStore } from "../collab-media-store"
import { ensureMediaForOp } from "./media-sync"
import { addMissingResources } from "./resources-sync"
import { lookup as sharedFolderFile } from "./host-folder"

/**
 * The host side of shared editing. Collaborators' edits arrive here (relayed
 * by Rust), are validated and decided by `lib/collab/remote-ops`, and are
 * applied to the host's own schedule store; the next snapshot carries the
 * result and an ack back to everyone. The host also keeps the presence list
 * and the item edit locks, and holds edits that need approval while the
 * service is live.
 *
 * Each collaborator names itself with a random `clientId` per join. The first
 * message on a connection binds that id to the connection; anything later
 * claiming another connection's id is ignored, so one peer can't release
 * another's locks or acknowledge its edits. The one exception is the *same
 * device* reconnecting after a drop, often before the host has noticed the
 * old connection die: its id moves to the new connection, and its acks are
 * kept for a while after it leaves so edits it resends aren't applied twice.
 */

/** Keep a departed collaborator's acks this long (covers reconnecting). */
const ACK_RETENTION_MS = 30 * 60 * 1000

const PRESENCE_PUBLISH_MS = 100
/** Check for lapsed locks this often. */
const LOCK_SWEEP_MS = 15_000

const HOST = collab.HOST_PARTICIPANT_ID

export interface HostEditingDeps {
  /** The relay's peers right now (from the session store). */
  getPeers: () => readonly PeerInfo[]
  /** Publish the shared schedule soon: acks changed. */
  requestSnapshot: () => void
}

interface HostEditing {
  deps: HostEditingDeps
  clientByConn: Map<string, string>
  connByClient: Map<string, string>
  /** clientId → the device it belongs to (for reconnects). */
  deviceByClient: Map<string, string>
  /** clientId → when its connection ended (acks are pruned later). */
  leftAt: Map<string, number>
  /** clientId → highest edit seq handled. */
  acks: Record<string, number>
  /** clientId → the item it has selected. */
  viewing: Map<string, string | null>
  locks: ItemLock[]
  /** Presence as last set, without lock refresh times (to skip no-op publishes). */
  lastKey: string
  publishTimer: ReturnType<typeof setTimeout> | null
  requestTimer: ReturnType<typeof setTimeout> | null
}

let host: HostEditing | null = null

function sharedSchedule() {
  return useScheduleStore.getState().getActiveSchedule()
}

function serviceLive(): boolean {
  return useBroadcastStore.getState().isLive
}

function hostName(): string {
  const { sessionName } = useCollabStore.getState().policy
  return collab.participantName(
    useAuthStore.getState().user?.name,
    sessionName || "Host"
  )
}

function inShared(itemId: string | null): itemId is string {
  return (
    itemId !== null &&
    (sharedSchedule()?.items.some((i) => i.id === itemId) ?? false)
  )
}

function sendResult(connId: string, result: OpResult) {
  void gateway.sendOpResult(connId, result).catch(() => false)
}

function schedulePublish() {
  if (!host || host.publishTimer) return
  host.publishTimer = setTimeout(() => {
    if (!host) return
    host.publishTimer = null
    const { presence } = useCollabEditStore.getState()
    if (presence) void gateway.publishPresence(presence).catch(() => {})
  }, PRESENCE_PUBLISH_MS)
}

/**
 * Rebuild presence (participants, locks, editing rules) from current state.
 * Lapsed locks and locks on items that left the schedule are dropped here.
 * Publishes only when something visible changed.
 */
export function refreshPresence() {
  if (!host) return
  const schedule = sharedSchedule()
  host.locks = collab.pruneLocks(
    collab.expireLocks(host.locks, Date.now(), collab.LOCK_TTL_MS, HOST),
    schedule
  )
  const { selectedItemId } = useScheduleStore.getState()
  const participants: Participant[] = [
    {
      id: HOST,
      name: hostName(),
      isHost: true,
      viewingItemId: inShared(selectedItemId) ? selectedItemId : null,
    },
  ]
  for (const peer of host.deps.getPeers()) {
    if (peer.status !== "accepted") continue
    const clientId = host.clientByConn.get(peer.connId)
    if (!clientId) continue
    participants.push({
      id: clientId,
      name: collab.participantName(peer.userName, peer.deviceName),
      isHost: false,
      viewingItemId: host.viewing.get(clientId) ?? null,
    })
  }
  const presence: SessionPresence = {
    scheduleId: schedule?.id ?? null,
    participants,
    locks: host.locks,
    editing: collab.editingRulesFor(useCollabStore.getState().policy, {
      isServiceLive: serviceLive(),
    }),
    ...mediaPresence(schedule),
  }
  const key = JSON.stringify({
    ...presence,
    locks: presence.locks.map(({ refreshedAt: _r, ...lock }) => lock),
  })
  if (key === host.lastKey) return
  host.lastKey = key
  useCollabEditStore.setState((s) => ({
    presence,
    sharedScheduleId: presence.scheduleId,
    presenceIndex: collab.indexPresence(presence, HOST, s.presenceIndex),
  }))
  schedulePublish()
}

/** The host's media sync for the shared schedule's items, if any. */
function mediaPresence(
  schedule: ReturnType<typeof sharedSchedule>
): Pick<SessionPresence, "media"> {
  const { status } = useCollabMediaStore.getState()
  const media: NonNullable<SessionPresence["media"]> = {}
  for (const item of collab.mediaItems(schedule)) {
    const s = status[item.mediaAssetId]
    if (s) media[item.mediaAssetId] = s
  }
  return Object.keys(media).length > 0 ? { media } : {}
}

/**
 * Bind a collaborator's client id to its connection on first use; false when
 * the id belongs to another connection (then the message is ignored). Shared
 * with the go-live driver: one id per collaborator for everything.
 */
export function bind(
  connId: string,
  clientId: string,
  deviceId: string
): boolean {
  if (!host) return false
  const bound = host.clientByConn.get(connId)
  if (bound !== undefined) return bound === clientId
  const previous = host.connByClient.get(clientId)
  if (previous !== undefined) {
    // Only the same device may carry its id over to a new connection.
    if (host.deviceByClient.get(clientId) !== deviceId) return false
    host.clientByConn.delete(previous)
  } else if (
    host.deviceByClient.has(clientId) &&
    host.deviceByClient.get(clientId) !== deviceId
  ) {
    return false
  }
  host.clientByConn.set(connId, clientId)
  host.connByClient.set(clientId, connId)
  host.deviceByClient.set(clientId, deviceId)
  host.leftAt.delete(clientId)
  return true
}

function onPresence(peer: PeerInfo, update: PresenceUpdate | null) {
  if (!host || !update || !bind(peer.connId, update.clientId, peer.deviceId))
    return
  const { policy } = useCollabStore.getState()
  const device = collab.findDevice(policy, peer.deviceId)
  const mayEdit =
    !!device &&
    collab.canEdit(policy, device, { isServiceLive: serviceLive() }) !== "deny"
  host.viewing.set(
    update.clientId,
    inShared(update.viewingItemId) ? update.viewingItemId : null
  )
  // Someone who can't edit doesn't get to lock others out either.
  const editing =
    mayEdit && inShared(update.editingItemId) ? update.editingItemId : null
  host.locks = collab.setEditing(
    host.locks,
    {
      id: update.clientId,
      name: collab.participantName(peer.userName, peer.deviceName),
    },
    editing,
    Date.now(),
    { takeOver: update.takeOver && device?.role === "cohost" }
  ).locks
  refreshPresence()
}

/**
 * Apply a collaborator's edit: add the songs / presentations / themes it
 * brought that this machine lacks first (so the item renders at once), then
 * fetch any media file it refers to from that collaborator.
 */
function applyRemote(
  op: ScheduleOp,
  connId: string,
  resources: SessionResources | undefined
) {
  if (resources) addMissingResources(resources, connId)
  useScheduleStore.setState((s) =>
    applyExternalOp(s, collab.stampOp(op, Date.now()))
  )
  ensureMediaForOp(op, useScheduleStore.getState().schedules, connId)
}

function onOp(peer: PeerInfo, req: OpRequest | null) {
  if (!host || !req || !bind(peer.connId, req.clientId, peer.deviceId)) return
  // Already handled (a resend); never apply an edit twice.
  if (req.seq <= (host.acks[req.clientId] ?? 0)) return
  host.acks[req.clientId] = req.seq

  // A shared-folder item plays from the host's own copy; one naming a file
  // that isn't in the folder is refused.
  const resolved = collab.resolveSharedOp(req.op, sharedFolderFile)
  if (!resolved) {
    sendResult(peer.connId, {
      type: "rejected",
      seq: req.seq,
      reason: "invalid",
      holderName: null,
    })
    host.deps.requestSnapshot()
    return
  }
  req = { ...req, op: resolved }

  const { policy } = useCollabStore.getState()
  const shared = sharedSchedule()
  const decision = collab.decideRemoteOp({
    policy,
    device: collab.findDevice(policy, peer.deviceId),
    ctx: { isServiceLive: serviceLive() },
    shared,
    locks: host.locks,
    senderId: req.clientId,
    op: req.op,
  })
  switch (decision.kind) {
    case "apply":
      applyRemote(req.op, peer.connId, req.resources)
      break
    case "request": {
      const now = Date.now()
      const request: EditRequest = {
        requestId: crypto.randomUUID(),
        connId: peer.connId,
        deviceId: peer.deviceId,
        clientId: req.clientId,
        name: collab.participantName(peer.userName, peer.deviceName),
        op: req.op,
        ...(req.resources ? { resources: req.resources } : {}),
        summary: collab.summarizeOp(req.op, shared),
        createdAt: now,
        expiresAt: now + policy.approvalTimeout.seconds * 1000,
      }
      useCollabEditStore.setState((s) => ({
        editRequests: [...s.editRequests, request],
      }))
      sendResult(peer.connId, {
        type: "requested",
        seq: req.seq,
        requestId: request.requestId,
      })
      scheduleRequestExpiry()
      break
    }
    case "reject":
      sendResult(peer.connId, {
        type: "rejected",
        seq: req.seq,
        reason: decision.reason,
        holderName: decision.holderName ?? null,
      })
      break
  }
  host.deps.requestSnapshot()
}

/** A collaborator's edit or presence, relayed from an accepted peer. */
export function handlePeerMessage(event: PeerMessageEvent) {
  if (!host) return
  const peer = host.deps
    .getPeers()
    .find((p) => p.connId === event.connId && p.deviceId === event.deviceId)
  if (!peer || peer.status !== "accepted") return
  if (event.kind === "presence") {
    onPresence(peer, collab.parsePresenceUpdate(event.payload))
  } else {
    onOp(peer, collab.parseOpRequest(event.payload))
  }
}

type Outcome = "approve" | "declined" | "timed-out"

/** End one request: apply it (if it still makes sense) or tell the sender no. */
function finish(request: EditRequest, outcome: Outcome) {
  if (outcome !== "approve") {
    sendResult(request.connId, {
      type: "declined",
      requestId: request.requestId,
      reason: outcome,
    })
    return
  }
  const problem = collab.opProblem(request.op, sharedSchedule())
  if (problem) {
    sendResult(request.connId, {
      type: "declined",
      requestId: request.requestId,
      reason: problem,
    })
    return
  }
  applyRemote(request.op, request.connId, request.resources)
  sendResult(request.connId, {
    type: "approved",
    requestId: request.requestId,
  })
}

function answer(requestId: string, outcome: Outcome) {
  const { request, rest } = collab.takeRequest(
    useCollabEditStore.getState().editRequests,
    requestId
  )
  if (!request) return
  useCollabEditStore.setState({ editRequests: rest })
  finish(request, outcome)
  scheduleRequestExpiry()
}

function expireRequests() {
  if (!host) return
  host.requestTimer = null
  const { expired, rest } = collab.takeExpired(
    useCollabEditStore.getState().editRequests,
    Date.now()
  )
  if (expired.length > 0) {
    useCollabEditStore.setState({ editRequests: rest })
    const onTimeout =
      collab.timeoutDecision(useCollabStore.getState().policy) === "allow"
        ? "approve"
        : "timed-out"
    for (const request of expired) finish(request, onTimeout)
  }
  scheduleRequestExpiry()
}

function scheduleRequestExpiry() {
  if (!host) return
  if (host.requestTimer) clearTimeout(host.requestTimer)
  host.requestTimer = null
  const delay = collab.nextExpiry(
    useCollabEditStore.getState().editRequests,
    Date.now()
  )
  if (delay !== null) host.requestTimer = setTimeout(expireRequests, delay)
}

/** A connection ended: release its locks and forget its pending requests. */
export function peerLeft(connId: string) {
  if (!host) return
  const clientId = host.clientByConn.get(connId)
  if (clientId !== undefined) {
    host.clientByConn.delete(connId)
    host.connByClient.delete(clientId)
    host.viewing.delete(clientId)
    host.leftAt.set(clientId, Date.now())
    host.locks = collab.releaseHolder(host.locks, clientId)
  }
  const { rest } = collab.takeForConn(
    useCollabEditStore.getState().editRequests,
    connId
  )
  useCollabEditStore.setState({ editRequests: rest })
  scheduleRequestExpiry()
  refreshPresence()
}

/** Acks for the next snapshot. */
export function snapshotAcks(): Record<string, number> {
  if (!host) return {}
  const now = Date.now()
  for (const [clientId, at] of host.leftAt) {
    if (now - at > ACK_RETENTION_MS) {
      host.leftAt.delete(clientId)
      host.deviceByClient.delete(clientId)
      delete host.acks[clientId]
    }
  }
  return { ...host.acks }
}

function setEditing(
  scheduleId: string,
  itemId: string | null,
  opts: { takeOver?: boolean }
) {
  if (!host) return
  const shared = scheduleId === sharedSchedule()?.id && inShared(itemId)
  host.locks = collab.setEditing(
    host.locks,
    { id: HOST, name: hostName() },
    shared ? itemId : null,
    Date.now(),
    opts
  ).locks
  refreshPresence()
}

/** Start shared editing on the host. Returns the teardown. */
export function startHostEditing(deps: HostEditingDeps): () => void {
  host = {
    deps,
    clientByConn: new Map(),
    connByClient: new Map(),
    deviceByClient: new Map(),
    leftAt: new Map(),
    acks: {},
    viewing: new Map(),
    locks: [],
    lastKey: "",
    publishTimer: null,
    requestTimer: null,
  }
  useCollabEditStore.setState({ selfId: HOST, canTakeOver: true })
  const disposeDriver = setEditingDriver({
    setEditing,
    answerEditRequest: (requestId, approve) =>
      answer(requestId, approve ? "approve" : "declined"),
  })

  const unsubSchedule = useScheduleStore.subscribe((s, prev) => {
    if (
      s.schedules !== prev.schedules ||
      s.activeScheduleId !== prev.activeScheduleId ||
      s.selectedItemId !== prev.selectedItemId
    )
      refreshPresence()
  })
  const unsubPolicy = useCollabStore.subscribe((s, prev) => {
    if (s.policy !== prev.policy) refreshPresence()
  })
  const unsubLive = useBroadcastStore.subscribe((s, prev) => {
    if (s.isLive !== prev.isLive) refreshPresence()
  })
  const unsubMedia = useCollabMediaStore.subscribe((s, prev) => {
    if (s.status !== prev.status) refreshPresence()
  })
  const sweep = setInterval(refreshPresence, LOCK_SWEEP_MS)
  refreshPresence()

  return () => {
    if (host?.publishTimer) clearTimeout(host.publishTimer)
    if (host?.requestTimer) clearTimeout(host.requestTimer)
    clearInterval(sweep)
    unsubSchedule()
    unsubPolicy()
    unsubLive()
    unsubMedia()
    host = null
    disposeDriver()
  }
}
