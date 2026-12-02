import { create } from "zustand"

import * as collab from "@/lib/collab"
import * as gateway from "@/services/collab-gateway"
import { setOutputGate } from "@/services/output-gate"
import type {
  AdminAction,
  AdminState,
  ClientEvent,
  DiscoveredHost,
  Disconnect,
  HostStarted,
  JoinRequestEvent,
  JoinTarget,
  LiveResult,
  OpResult,
  ThumbsResult,
  UploadResult,
  PeerActionEvent,
  PeerInfo,
  PeerMessageEvent,
  RefusalReason,
  SessionLiveState,
  SessionSnapshot,
} from "@/types/collab-session"
import type { ServiceSchedule } from "@/types/schedule"

import { useAuthStore } from "./auth-store"
import { useBroadcastStore } from "./broadcast-store"
import * as clientEditing from "./collab/client-editing"
import * as clientLive from "./collab/client-live"
import * as hostEditing from "./collab/host-editing"
import * as hostLive from "./collab/host-live"
import * as hostFolder from "./collab/host-folder"
import * as clientFiles from "./collab/client-files"
import * as mediaSync from "./collab/media-sync"
import {
  addMissingResources,
  resetReceivedResources,
  resourcesFor,
} from "./collab/resources-sync"
import { notifyMediaBlocked, useCollabMediaStore } from "./collab-media-store"
import { setMediaGate } from "./live-intercept"
import { startConnection, type Connection } from "./collab/connection"
import { turnOffAudienceOutputs } from "./collab/audience-outputs"
import {
  keepRegistered,
  watchRegistry,
  type RegistryStatus,
} from "./collab/registry"
import { useCollabEditStore } from "./collab-edit-store"
import { useCollabLiveStore } from "./collab-live-store"
import { useCollabStore } from "./collab-store"
import { useEntitlementsStore } from "./entitlements-store"
import { useMediaStore } from "./media-store"
import { useScheduleStore } from "./schedule-store"
import { useTeamStore } from "./team-store"

/**
 * The live collaboration session on this machine: hosting one, or following
 * someone else's. Orchestration only — the rules live in `lib/collab`, the
 * transport behind `services/collab-gateway`.
 *
 * Host: answers join requests with the policy, publishes the active schedule
 * and live state as they change, and removes peers the policy no longer
 * allows. Collaborator: merges the host's schedule in, mirrors which item is
 * live, and blocks main/NDI outputs while joined.
 *
 * Shared editing (collaborators' edits, presence, edit locks, approvals) runs
 * in `stores/collab/host-editing` and `client-editing`; going live together
 * (go-live requests, undo push, the activity log, mirroring the host's
 * output) in `host-live` and `client-live`. All are started and stopped with
 * the session here.
 */

/**
 * Dev builds treat any valid paid licence as including collaboration, until
 * LumenBO issues the `collaboration` feature (plan phase 0.2).
 */
const ALLOW_PAID_WITHOUT_FEATURE = import.meta.env.DEV

const SNAPSHOT_DEBOUNCE_MS = 150
const UPDATE_DEBOUNCE_MS = 400
const ADMIN_DEBOUNCE_MS = 100

export type ClientStatus =
  | "connecting"
  | "pending"
  | "joined"
  /** The connection dropped; trying to get back to the same host. */
  | "reconnecting"
  | "ended"

/** Why a joined (or joining) session ended. */
export type SessionEnd =
  | { kind: "refused"; reason: RefusalReason }
  | { kind: "kicked"; reason: string }
  | { kind: "disconnected"; reason: Disconnect }

export interface HostSession {
  info: HostStarted
  peers: PeerInfo[]
  /** New devices waiting for the host user's approval. */
  approvals: JoinRequestEvent[]
  /** Whether teammates can find this host through LumenBO. */
  registry: RegistryStatus
}

export interface ClientSession {
  status: ClientStatus
  hostId: string | null
  hostName: string | null
  role: string | null
  sessionScheduleId: string | null
  /** The certificate fingerprint actually seen, once TLS is up. */
  fingerprint: string | null
  end: SessionEnd | null
  /** Co-hosts only: approvals and devices to manage, sent by the host. */
  admin: AdminState | null
  /** Unix ms the connection dropped, while reconnecting. */
  reconnectingSince: number | null
}

interface CollabSessionState {
  host: HostSession | null
  client: ClientSession | null
  discovered: DiscoveredHost[]
  discovering: boolean
  busy: boolean
  /** Last action failure, as a message for the UI. */
  error: string | null
  /**
   * Outputs that were on screen and got switched off to join a session
   * (the host drives the audience screens), for a one-time notice.
   */
  outputsTurnedOff: string[]
  clearOutputsTurnedOff: () => void

  startHosting: () => Promise<void>
  stopHosting: () => Promise<void>
  approveJoin: (connId: string) => Promise<void>
  declineJoin: (connId: string) => Promise<void>

  startDiscovery: () => Promise<void>
  stopDiscovery: () => Promise<void>
  /**
   * Join a host. Pass the discovered `host` when joining from the list: all
   * of its addresses are tried, and a known host whose certificate changed
   * is refused.
   */
  join: (
    target: JoinTarget,
    joinCode: string,
    host?: DiscoveredHost
  ) => Promise<void>
  leave: () => Promise<void>
  /** Forget a finished session's outcome (after the UI has shown it). */
  dismissClient: () => void
  clearError: () => void
  /** As a co-host: ask the host to apply an admin action. */
  cohostAction: (action: AdminAction) => Promise<void>
}

/** Whether this machine's own licence may host or join. */
export function canUseCollaboration(): boolean {
  const { entitlement, licenseToken } = useEntitlementsStore.getState()
  return (
    licenseToken !== null &&
    collab.licenceHasCollaboration(
      {
        valid: entitlement.tier !== "free",
        tier: entitlement.tier,
        features: entitlement.features,
      },
      ALLOW_PAID_WITHOUT_FEATURE
    )
  )
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

// ── Host wiring ──

let hostTeardown: (() => void) | null = null

function activeSchedule() {
  return useScheduleStore.getState().getActiveSchedule()
}

async function refreshPeers() {
  const peers = await gateway.listPeers().catch(() => null)
  if (!peers) return
  useCollabSessionStore.setState((s) =>
    s.host ? { host: { ...s.host, peers } } : s
  )
  hostEditing.refreshPresence()
  fetchMissingMedia()
}

/**
 * The host's media items it can't play, with nobody known to have sent them
 * (items already in the schedule before anyone joined): ask the connected
 * collaborators, one after another, until one has the file. Each is asked at
 * most once per file, so this is cheap to call whenever peers or the
 * schedule change.
 */
function fetchMissingMedia() {
  const host = useCollabSessionStore.getState().host
  if (!host) return
  const peers = host.peers
    .filter((p) => p.status === "accepted")
    .map((p) => p.connId)
  if (peers.length > 0) mediaSync.ensureScheduleMedia(activeSchedule(), peers)
}

/**
 * What this machine may serve: the shared schedule's media and slide files,
 * and (on a collaborator) files it offered to the host's shared folder.
 */
function servableFor(shared: ServiceSchedule | null | undefined) {
  return (key: collab.FileKey) =>
    key.kind === "upload"
      ? clientFiles.uploadPath(key.uploadId)
      : collab.servableFile(
          key,
          shared,
          collab.sharedFiles(
            shared,
            resourcesFor(collab.referencedIds(shared))
          ),
          (id) =>
            useMediaStore.getState().assets.find((a) => a.id === id)?.filePath
        )
}

/** Kick peers the policy no longer allows; push role changes to the rest. */
function enforcePolicy() {
  const host = useCollabSessionStore.getState().host
  if (!host) return
  const { policy } = useCollabStore.getState()
  const removals = collab.peersToRemove(policy, host.peers, activeSchedule())
  const roles = collab.roleChanges(policy, host.peers)
  if (removals.length === 0 && roles.length === 0) return
  void Promise.all([
    ...removals.map((r) => gateway.kickPeer(r.connId, r.reason)),
    ...roles.map((r) => gateway.setPeerRole(r.connId, r.role)),
  ]).then(refreshPeers, refreshPeers)
}

async function handleJoinRequest(req: JoinRequestEvent) {
  const { policy } = useCollabStore.getState()
  const decision = collab.canJoin(policy, {
    deviceId: req.deviceId,
    licence: collab.joinLicenceFromWire(
      req.licence,
      ALLOW_PAID_WITHOUT_FEATURE
    ),
    // Joiner tokens carry no team yet, so this only matters once LumenBO adds
    // the organization claim (plan phase 0.1).
    hostOrgId: useTeamStore.getState().selectedOrganizationId,
    activeSchedule: activeSchedule() ?? null,
  })
  const resolution = collab.resolutionFor(decision, policy, req.deviceId)
  if (resolution.kind === "accept") {
    // Only accepted devices become "known": a device still awaiting approval
    // must not skip approval next time.
    useCollabStore.getState().recordDeviceSeen(
      {
        deviceId: req.deviceId,
        name: req.deviceName,
        userName: req.userName,
      },
      Date.now()
    )
  } else if (resolution.kind === "pending") {
    useCollabSessionStore.setState((s) =>
      s.host
        ? { host: { ...s.host, approvals: [...s.host.approvals, req] } }
        : s
    )
  }
  await gateway.resolveJoin(req.connId, resolution).catch(() => false)
  await refreshPeers()
}

function handlePeerLeft({ connId }: { connId: string }) {
  const peer = useCollabSessionStore
    .getState()
    .host?.peers.find((p) => p.connId === connId)
  if (peer?.status === "accepted") {
    useCollabStore.getState().markDeviceSeen(peer.deviceId, Date.now())
  }
  useCollabSessionStore.setState((s) =>
    s.host
      ? {
          host: {
            ...s.host,
            peers: s.host.peers.filter((p) => p.connId !== connId),
            approvals: s.host.approvals.filter((a) => a.connId !== connId),
          },
        }
      : s
  )
  hostEditing.peerLeft(connId)
  hostLive.peerLeft(connId)
  hostFolder.peerLeft(connId)
  mediaSync.peerGone(connId)
}

/** A collaborator's edit, presence update or go-live request. */
function handlePeerMessage(event: PeerMessageEvent) {
  if (event.kind === "op" || event.kind === "presence") {
    hostEditing.handlePeerMessage(event)
    return
  }
  const peer = useCollabSessionStore
    .getState()
    .host?.peers.find(
      (p) => p.connId === event.connId && p.deviceId === event.deviceId
    )
  if (peer?.status !== "accepted") return
  if (event.kind === "live") hostLive.handleLiveRequest(peer, event.payload)
  else if (event.kind === "thumbs")
    hostFolder.handleThumbsRequest(peer, event.payload)
  else hostFolder.handleUploadRequest(peer, event.payload)
}

/**
 * A co-host asked to manage the session. Re-checked here against the current
 * policy (the sender must be an accepted peer whose device is a co-host, and
 * the action must be one a co-host may take), then applied exactly as if the
 * host had done it.
 */
function handlePeerAction(event: PeerActionEvent) {
  const session = useCollabSessionStore.getState()
  const peer = session.host?.peers.find((p) => p.connId === event.connId)
  if (!peer || peer.status !== "accepted" || peer.deviceId !== event.deviceId)
    return
  const action = collab.parseAdminAction(event.action)
  if (!action) return
  const policyStore = useCollabStore.getState()
  if (
    !collab.authorizeAdminAction(policyStore.policy, peer.deviceId, action).ok
  )
    return
  switch (action.type) {
    case "approve":
      void session.approveJoin(action.connId)
      break
    case "decline":
      void session.declineJoin(action.connId)
      break
    case "setRole":
      policyStore.setDeviceRole(action.deviceId, action.role)
      break
    case "setBlocked":
      policyStore.setDeviceBlocked(action.deviceId, action.blocked)
      break
    case "approveEdit":
    case "declineEdit":
      useCollabEditStore
        .getState()
        .answerEditRequest(action.requestId, action.type === "approveEdit")
      break
    case "approveLive":
    case "declineLive":
      hostLive.answerLiveRequest(
        action.requestId,
        action.type === "approveLive",
        collab.participantName(peer.userName, peer.deviceName)
      )
      break
    case "setExcluded": {
      const scheduleId = useScheduleStore.getState().activeScheduleId
      if (scheduleId) {
        useScheduleStore
          .getState()
          .setDeviceExcludedForService(
            scheduleId,
            action.deviceId,
            action.excluded
          )
      }
      break
    }
  }
}

/**
 * Keep every co-host's admin view current, and clear it for peers that stop
 * being co-hosts. Debounced: a single change often touches policy, peers and
 * approvals together. Returns the teardown.
 */
function wireAdminPublishing(): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  const recipients = new Set<string>()

  const publish = () => {
    const host = useCollabSessionStore.getState().host
    if (!host) return
    const { policy } = useCollabStore.getState()
    const schedule = activeSchedule()
    const cohosts = host.peers.filter(
      (p) =>
        p.status === "accepted" &&
        collab.findDevice(policy, p.deviceId)?.role === "cohost"
    )
    const current = new Set(cohosts.map((p) => p.connId))
    for (const connId of recipients) {
      if (!current.has(connId)) {
        void gateway.sendAdminState(connId, null).catch(() => false)
        recipients.delete(connId)
      }
    }
    for (const peer of cohosts) {
      recipients.add(peer.connId)
      const state = collab.buildAdminState(
        policy,
        host.peers,
        host.approvals,
        schedule,
        peer.deviceId,
        useCollabEditStore.getState().editRequests,
        useCollabLiveStore.getState().liveRequests
      )
      void gateway.sendAdminState(peer.connId, state).catch(() => false)
    }
  }
  const schedulePublish = () => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      publish()
    }, ADMIN_DEBOUNCE_MS)
  }

  const unsubSession = useCollabSessionStore.subscribe((s, prev) => {
    if (
      s.host?.peers !== prev.host?.peers ||
      s.host?.approvals !== prev.host?.approvals
    )
      schedulePublish()
  })
  const unsubPolicy = useCollabStore.subscribe((s, prev) => {
    if (s.policy !== prev.policy) schedulePublish()
  })
  const unsubSchedule = useScheduleStore.subscribe((s, prev) => {
    if (
      s.activeScheduleId !== prev.activeScheduleId ||
      s.schedules !== prev.schedules
    )
      schedulePublish()
  })
  const unsubEdits = useCollabEditStore.subscribe((s, prev) => {
    if (s.editRequests !== prev.editRequests) schedulePublish()
  })
  const unsubLive = useCollabLiveStore.subscribe((s, prev) => {
    if (s.liveRequests !== prev.liveRequests) schedulePublish()
  })

  return () => {
    if (timer) clearTimeout(timer)
    unsubSession()
    unsubPolicy()
    unsubSchedule()
    unsubEdits()
    unsubLive()
  }
}

/**
 * Publish the shared schedule (debounced: edits arrive in bursts) and the live
 * state (immediately, but only when it actually changed), and keep the relay
 * in step with policy and settings edits. Returns the teardown.
 */
function wireHostPublishing(): () => void {
  let snapshotTimer: ReturnType<typeof setTimeout> | null = null
  let updateTimer: ReturnType<typeof setTimeout> | null = null
  let lastLive = ""

  let lastResources = ""
  const publishSnapshot = () => {
    const schedule = activeSchedule()
    const snapshot: SessionSnapshot = {
      ...collab.buildSnapshot(schedule),
      acks: hostEditing.snapshotAcks(),
    }
    void gateway.publishSnapshot(snapshot).catch(() => {})
    // Songs / presentations / themes the items need, when they changed
    // (including a slide re-pointed at a file received from a collaborator).
    const resources = resourcesFor(collab.referencedIds(schedule))
    const key = `${collab.resourcesKey(resources)}|${collab
      .resourceFilePaths(resources)
      .join(",")}`
    if (key !== lastResources) {
      lastResources = key
      void gateway.publishResources(resources).catch(() => {})
    }
    fetchMissingMedia()
  }
  const scheduleSnapshot = () => {
    if (snapshotTimer) clearTimeout(snapshotTimer)
    snapshotTimer = setTimeout(() => {
      snapshotTimer = null
      publishSnapshot()
    }, SNAPSHOT_DEBOUNCE_MS)
  }
  const publishLive = () => {
    const s = useScheduleStore.getState()
    const live: SessionLiveState = {
      ...collab.buildLiveState(
        s.getActiveSchedule(),
        s.activeItemIndex,
        s.activeSlideIndex
      ),
      output: collab.captureOutput(useBroadcastStore.getState()),
    }
    const key = JSON.stringify(live)
    if (key === lastLive) return
    lastLive = key
    void gateway.publishLive(live).catch(() => {})
  }

  publishSnapshot()
  publishLive()

  const unsubSchedule = useScheduleStore.subscribe((s, prev) => {
    const contentChanged =
      s.schedules !== prev.schedules ||
      s.activeScheduleId !== prev.activeScheduleId
    if (contentChanged) {
      scheduleSnapshot()
      enforcePolicy()
    }
    if (
      contentChanged ||
      s.activeItemIndex !== prev.activeItemIndex ||
      s.activeSlideIndex !== prev.activeSlideIndex
    ) {
      publishLive()
    }
  })

  const unsubPolicy = useCollabStore.subscribe((s, prev) => {
    if (s.policy === prev.policy) return
    enforcePolicy()
    const a = s.policy
    const b = prev.policy
    if (
      a.joinCode !== b.joinCode ||
      a.sessionName !== b.sessionName ||
      a.discoverable !== b.discoverable
    ) {
      if (updateTimer) clearTimeout(updateTimer)
      updateTimer = setTimeout(() => {
        updateTimer = null
        const p = useCollabStore.getState().policy
        void gateway
          .updateHosting({
            joinCode: p.joinCode,
            sessionName: p.sessionName,
            discoverable: p.discoverable,
          })
          .then((discoveryError) =>
            useCollabSessionStore.setState((st) =>
              st.host
                ? {
                    host: {
                      ...st.host,
                      info: {
                        ...st.host.info,
                        discoverable: p.discoverable && !discoveryError,
                        discoveryError,
                      },
                    },
                  }
                : st
            )
          )
          .catch(() => {})
      }, UPDATE_DEBOUNCE_MS)
    }
  })

  // What the audience sees changed: tell collaborators.
  const unsubOutput = useBroadcastStore.subscribe((s, prev) => {
    if (collab.outputChanged(s, prev)) publishLive()
  })

  const stopAdmin = wireAdminPublishing()
  const stopEditing = hostEditing.startHostEditing({
    getPeers: () => useCollabSessionStore.getState().host?.peers ?? [],
    requestSnapshot: scheduleSnapshot,
  })
  const stopLive = hostLive.startHostLive()
  const stopFolder = hostFolder.startHostFolder()
  const stopMedia = mediaSync.startMediaSync({
    servable: (key) => servableFor(activeSchedule())(key),
    limitBytes: () =>
      collab.mediaSyncLimitBytes(
        useCollabStore.getState().policy.mediaSyncMaxMb
      ),
  })
  // A collaborator's media item can't air until its file has arrived.
  const removeMediaGate = setMediaGate((item) => {
    if (item.type !== "media") return null
    const blocked = collab.syncBlock(
      useCollabMediaStore.getState().status[item.mediaAssetId]
    )
    if (!blocked) return null
    notifyMediaBlocked(item.label, blocked)
    return blocked.state
  })

  return () => {
    if (snapshotTimer) clearTimeout(snapshotTimer)
    if (updateTimer) clearTimeout(updateTimer)
    unsubSchedule()
    unsubPolicy()
    unsubOutput()
    stopAdmin()
    stopEditing()
    stopLive()
    removeMediaGate()
    stopFolder()
    stopMedia()
    resetReceivedResources()
  }
}

// ── Collaborator wiring ──

let clientTeardown: (() => void) | null = null

function setClient(patch: Partial<ClientSession>) {
  useCollabSessionStore.setState((s) =>
    s.client ? { client: { ...s.client, ...patch } } : s
  )
}

/** End the session locally: keep the schedule as a copy, unblock outputs. */
function finishClient(end: SessionEnd | null) {
  connection?.cancel()
  connection = null
  clientTeardown?.()
  clientTeardown = null
  const hostId = useCollabSessionStore.getState().client?.hostId ?? null
  useScheduleStore.setState((s) => ({
    schedules: collab.detachSessionSchedules(s.schedules, hostId, Date.now()),
  }))
  setClient({ status: "ended", end, admin: null })
}

/**
 * Merge the shared schedule as this collaborator sees it (the host's snapshot
 * plus its own unacknowledged edits) into the schedule list.
 */
function renderSessionSchedule(view: ServiceSchedule | null) {
  const client = useCollabSessionStore.getState().client
  if (!client?.hostId) return
  const host = { hostId: client.hostId, hostName: client.hostName ?? "" }
  const schedule = useScheduleStore.getState()
  const merged = collab.mergeSessionSchedule(
    schedule.schedules,
    view,
    host,
    Date.now()
  )
  useScheduleStore.setState({ schedules: merged.schedules })
  if (merged.sessionScheduleId !== client.sessionScheduleId) {
    setClient({ sessionScheduleId: merged.sessionScheduleId })
    // Follow the host onto its schedule (and off it when it closes).
    if (merged.sessionScheduleId !== null) {
      useScheduleStore.getState().setActiveSchedule(merged.sessionScheduleId)
    }
  }
}

/**
 * Mirror which item/slide is live on the host by index only. Deliberately not
 * `goToItem`: that would present locally and log song usage a second time.
 */
function applyLive(live: SessionLiveState) {
  if (live.output) clientLive.mirrorOutput(live.output)
  const client = useCollabSessionStore.getState().client
  const schedule = useScheduleStore.getState()
  if (!client?.sessionScheduleId) return
  if (schedule.activeScheduleId !== client.sessionScheduleId) return
  const at = collab.liveIndices(schedule.getActiveSchedule(), live)
  useScheduleStore.setState({
    activeItemIndex: at?.itemIndex ?? null,
    activeSlideIndex: at?.slideIndex ?? null,
  })
}

type HostResult = OpResult | LiveResult | UploadResult | ThumbsResult

function isLiveResult(r: HostResult): r is LiveResult {
  return r.type.startsWith("live")
}

function isUploadResult(r: HostResult): r is UploadResult {
  return r.type.startsWith("upload")
}

function handleClientEvent(event: ClientEvent) {
  if (event.type === "connected") {
    setClient({ fingerprint: event.fingerprint })
    connection?.connected(event.fingerprint, {
      ip: event.ip,
      port: event.port,
    })
    return
  }
  if (event.type === "disconnected") {
    const current = useCollabSessionStore.getState().client
    // A refusal or kick already explained the end; the close that follows it
    // shouldn't overwrite that reason.
    if (current?.status === "ended") return
    if (event.reason.kind === "left") {
      finishClient(null)
      return
    }
    // A drop after joining: try to get back to the same host.
    if (connection?.disconnected(event.reason)) return
    finishClient({ kind: "disconnected", reason: event.reason })
    return
  }
  const msg = event.message
  switch (msg.type) {
    case "welcome":
      setClient({
        status: "joined",
        hostId: msg.hostId,
        hostName: msg.sessionName || null,
        role: msg.role,
        reconnectingSince: null,
      })
      clientEditing.roleChanged(msg.role)
      clientEditing.sendPresence(true)
      connection?.welcomed(msg.hostId, msg.sessionName)
      break
    case "pending":
      setClient({ status: "pending" })
      break
    case "refused":
      finishClient({ kind: "refused", reason: msg.reason })
      break
    case "kicked":
      finishClient({ kind: "kicked", reason: msg.reason })
      break
    case "role":
      setClient({ role: msg.role })
      clientEditing.roleChanged(msg.role)
      break
    case "admin":
      setClient({ admin: msg.payload })
      break
    case "snapshot": {
      const payload = msg.payload as SessionSnapshot
      renderSessionSchedule(clientEditing.receiveSnapshot(payload))
      // Fetch the host's media files this machine doesn't have.
      mediaSync.ensureScheduleMedia(payload.schedule, [null])
      break
    }
    case "resources":
      addMissingResources(collab.parseResources(msg.payload), null)
      break
    case "opResult":
      if (isLiveResult(msg.payload)) clientLive.receiveLiveResult(msg.payload)
      else if (isUploadResult(msg.payload))
        clientFiles.receiveUploadResult(msg.payload)
      else if (msg.payload.type === "thumbs")
        clientFiles.receiveThumbs(msg.payload)
      else clientEditing.receiveOpResult(msg.payload)
      break
    case "catalog":
      clientFiles.receiveCatalog(msg.payload)
      break
    case "presence":
      clientEditing.receivePresence(msg.payload)
      break
    case "live":
      applyLive(msg.payload as SessionLiveState)
      break
    case "ping":
      break
  }
}

/** Refuse main/NDI outputs while joined; stage outputs stay allowed. */
const COLLABORATOR_OUTPUT_GATE = (
  kind: "display" | "ndi",
  mode: "normal" | "stage"
): string | null =>
  kind === "ndi" || mode === "normal"
    ? "Only the host can drive the main and NDI outputs while you're in a collaboration session."
    : null

export const useCollabSessionStore = create<CollabSessionState>((set, get) => ({
  host: null,
  client: null,
  discovered: [],
  discovering: false,
  busy: false,
  error: null,
  outputsTurnedOff: [],

  startHosting: async () => {
    if (get().host || get().busy) return
    if (get().client && get().client!.status !== "ended") {
      set({ error: "Leave the session you joined before hosting." })
      return
    }
    if (!canUseCollaboration()) {
      set({ error: "Hosting needs a paid licence on this machine." })
      return
    }
    set({ busy: true, error: null })
    let disposeEvents: (() => void) | null = null
    try {
      disposeEvents = await gateway.subscribeAll([
        () => gateway.onJoinRequest((req) => void handleJoinRequest(req)),
        () => gateway.onPeerLeft(handlePeerLeft),
        () => gateway.onPeerAction(handlePeerAction),
        () => gateway.onPeerMessage(handlePeerMessage),
      ])
      const { policy } = useCollabStore.getState()
      const info = await gateway.startHosting({
        port: collab.DEFAULT_COLLAB_PORT,
        sessionName: policy.sessionName,
        joinCode: policy.joinCode,
        discoverable: policy.discoverable,
      })
      set({
        host: { info, peers: [], approvals: [], registry: "off" },
        client: null,
      })
      const stopPublishing = wireHostPublishing()
      const stopRegistry = keepRegistered(
        info,
        () => useCollabStore.getState().policy.sessionName,
        (registry) =>
          set((s) => (s.host ? { host: { ...s.host, registry } } : s))
      )
      useCollabStore.getState().setResumeHosting(true)
      const events = disposeEvents
      hostTeardown = () => {
        stopRegistry()
        stopPublishing()
        events()
      }
    } catch (err) {
      disposeEvents?.()
      set({ error: message(err) })
    } finally {
      set({ busy: false })
    }
  },

  stopHosting: async () => {
    hostTeardown?.()
    hostTeardown = null
    set({ host: null })
    useCollabStore.getState().setResumeHosting(false)
    await gateway.stopHosting().catch(() => {})
  },

  approveJoin: async (connId) => {
    const req = get().host?.approvals.find((a) => a.connId === connId)
    if (!req) return
    useCollabStore.getState().recordDeviceSeen(
      {
        deviceId: req.deviceId,
        name: req.deviceName,
        userName: req.userName,
      },
      Date.now()
    )
    const role =
      collab.findDevice(useCollabStore.getState().policy, req.deviceId)?.role ??
      collab.DEFAULT_DEVICE_ROLE
    set((s) =>
      s.host
        ? {
            host: {
              ...s.host,
              approvals: s.host.approvals.filter((a) => a.connId !== connId),
            },
          }
        : s
    )
    await gateway
      .resolveJoin(connId, { kind: "accept", role })
      .catch(() => false)
    await refreshPeers()
  },

  declineJoin: async (connId) => {
    set((s) =>
      s.host
        ? {
            host: {
              ...s.host,
              approvals: s.host.approvals.filter((a) => a.connId !== connId),
            },
          }
        : s
    )
    await gateway
      .resolveJoin(connId, { kind: "refuse", reason: "declined" })
      .catch(() => false)
  },

  startDiscovery: async () => {
    if (get().discovering) return
    set({ discovering: true })
    mdnsHosts = []
    registryHosts = []
    const publish = () =>
      set({ discovered: collab.mergeDiscovered(mdnsHosts, registryHosts) })
    try {
      const unlisten = await gateway.onDiscoveredHosts((hosts) => {
        mdnsHosts = hosts
        publish()
      })
      try {
        await gateway.startDiscovery()
      } catch (err) {
        unlisten()
        throw err
      }
      // The team registry finds hosts when the network filters mDNS.
      const stopRegistry = watchRegistry((hosts) => {
        registryHosts = hosts
        publish()
      })
      discoveryTeardown = () => {
        stopRegistry()
        unlisten()
      }
    } catch (err) {
      set({ discovering: false, error: message(err) })
    }
  },

  stopDiscovery: async () => {
    discoveryTeardown?.()
    discoveryTeardown = null
    mdnsHosts = []
    registryHosts = []
    set({ discovering: false, discovered: [] })
    await gateway.stopDiscovery().catch(() => {})
  },

  join: async (target, joinCode, host) => {
    if (get().busy) return
    if (
      host &&
      collab.certificateChanged(useCollabStore.getState().knownHosts, host)
    ) {
      set({
        error:
          "This host's security certificate has changed since you last joined. If the host replaced its certificate, join with its new connect code.",
      })
      return
    }
    if (get().host) {
      set({ error: "Stop hosting before joining another session." })
      return
    }
    const token = useEntitlementsStore.getState().licenseToken
    if (!token || !canUseCollaboration()) {
      set({ error: "Joining needs a paid licence on this machine." })
      return
    }
    set({ busy: true, error: null })
    clientTeardown?.()
    clientTeardown = null
    try {
      // The host drives the audience screens while joined: switch this
      // machine's main/NDI outputs off rather than refusing to join. Done
      // before the output gate goes up, and only reported when something
      // was actually on screen.
      const turnedOff = await turnOffAudienceOutputs()
      if (turnedOff.length > 0) set({ outputsTurnedOff: turnedOff })
      const unlisten = await gateway.onClientEvent(handleClientEvent)
      const removeGate = setOutputGate(COLLABORATOR_OUTPUT_GATE)
      const stopEditing = clientEditing.startClientEditing({
        getSession: () => {
          const c = useCollabSessionStore.getState().client
          return {
            // Edits made while reconnecting are queued and sent on rejoin.
            joined: c?.status === "joined" || c?.status === "reconnecting",
            role: c?.role ?? null,
            sessionScheduleId: c?.sessionScheduleId ?? null,
          }
        },
        render: () => renderSessionSchedule(clientEditing.currentView()),
      })
      const stopMedia = mediaSync.startMediaSync({
        servable: (key) => servableFor(clientEditing.currentView())(key),
        limitBytes: () =>
          collab.mediaSyncLimitBytes(collab.DEFAULT_MEDIA_SYNC_MB),
      })
      const stopLive = clientLive.startClientLive({
        getSession: () => {
          const c = useCollabSessionStore.getState().client
          return {
            joined: c?.status === "joined",
            sessionScheduleId: c?.sessionScheduleId ?? null,
          }
        },
      })
      clientTeardown = () => {
        stopLive()
        stopMedia()
        resetReceivedResources()
        clientFiles.resetClientFiles()
        stopEditing()
        unlisten()
        removeGate()
      }
      set({
        client: {
          status: "connecting",
          hostId: null,
          hostName: null,
          role: null,
          sessionScheduleId: null,
          fingerprint: null,
          admin: null,
          end: null,
          reconnectingSince: null,
        },
      })
      const connect = (to: JoinTarget) =>
        gateway.join({
          target: to,
          joinCode: joinCode.trim(),
          licenceToken: token,
          userName: useAuthStore.getState().user?.name ?? null,
        })
      const initial: JoinTarget[] =
        host && target.kind === "discovered"
          ? [
              target,
              ...host.addresses
                .filter((ip) => ip !== target.ip)
                .map((ip) => ({ ...target, ip })),
            ]
          : [target]
      await connect(initial[0]!)
      connection = startConnection(initial, {
        connect,
        setReconnecting: (since) => {
          // Transfers from the host died with the connection; the next
          // snapshot asks for those files again (and they resume).
          if (since !== null) mediaSync.peerGone(null)
          setClient(
            since === null
              ? { reconnectingSince: null }
              : { status: "reconnecting", reconnectingSince: since }
          )
        },
        giveUp: (reason) => finishClient({ kind: "disconnected", reason }),
        discovered: () => useCollabSessionStore.getState().discovered,
        startLooking: () => {
          // Look for the host's new address while reconnecting, unless
          // the person is already browsing.
          if (useCollabSessionStore.getState().discovering) return () => {}
          void useCollabSessionStore.getState().startDiscovery()
          return () => void useCollabSessionStore.getState().stopDiscovery()
        },
        rejoined: () => clientEditing.resendUnacked(),
      })
    } catch (err) {
      clientTeardown?.()
      clientTeardown = null
      set({ client: null, error: message(err) })
    } finally {
      set({ busy: false })
    }
  },

  leave: async () => {
    await gateway.leave().catch(() => {})
    // The `left` disconnect event may arrive after this; finishing here makes
    // leaving immediate, and the late event is ignored once ended.
    if (get().client && get().client!.status !== "ended") finishClient(null)
  },

  dismissClient: () => {
    if (get().client?.status === "ended") set({ client: null })
  },

  clearError: () => set({ error: null }),

  clearOutputsTurnedOff: () => set({ outputsTurnedOff: [] }),

  cohostAction: async (action) => {
    if (!get().client?.admin) return
    await gateway.sendAdminAction(action).catch(() => {})
  },
}))

let discoveryTeardown: (() => void) | null = null
let mdnsHosts: DiscoveredHost[] = []
let registryHosts: DiscoveredHost[] = []
let connection: Connection | null = null

/**
 * Called once at startup: if this machine was hosting when LumenLive last
 * closed, host again, so collaborators waiting to reconnect find it back.
 */
export async function resumeHostingIfWanted(): Promise<void> {
  if (!useCollabStore.getState().resumeHosting) return
  if (!canUseCollaboration()) return
  await useCollabSessionStore.getState().startHosting()
}
