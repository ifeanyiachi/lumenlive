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
  PeerActionEvent,
  PeerInfo,
  RefusalReason,
  SessionLiveState,
  SessionSnapshot,
} from "@/types/collab-session"

import { useAuthStore } from "./auth-store"
import { useBroadcastStore } from "./broadcast-store"
import { useCollabStore } from "./collab-store"
import { useEntitlementsStore } from "./entitlements-store"
import { useScheduleStore } from "./schedule-store"
import { useTeamStore } from "./team-store"

/**
 * The live collaboration session on this machine: hosting one, or following
 * someone else's. Orchestration only — the rules live in `lib/collab`, the
 * transport behind `services/collab-gateway`.
 *
 * Host: answers join requests with the policy, publishes the active schedule
 * and live state as they change, and removes peers the policy no longer
 * allows. Collaborator: merges the host's schedule in read-only, mirrors which
 * item is live, and blocks main/NDI outputs while joined.
 */

/**
 * Dev builds treat any valid paid licence as including collaboration, until
 * LumenBO issues the `collaboration` feature (plan phase 0.2).
 */
const ALLOW_PAID_WITHOUT_FEATURE = import.meta.env.DEV

const SNAPSHOT_DEBOUNCE_MS = 150
const UPDATE_DEBOUNCE_MS = 400
const ADMIN_DEBOUNCE_MS = 100

export type ClientStatus = "connecting" | "pending" | "joined" | "ended"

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
}

interface CollabSessionState {
  host: HostSession | null
  client: ClientSession | null
  discovered: DiscoveredHost[]
  discovering: boolean
  busy: boolean
  /** Last action failure, as a message for the UI. */
  error: string | null

  startHosting: () => Promise<void>
  stopHosting: () => Promise<void>
  approveJoin: (connId: string) => Promise<void>
  declineJoin: (connId: string) => Promise<void>

  startDiscovery: () => Promise<void>
  stopDiscovery: () => Promise<void>
  join: (target: JoinTarget, joinCode: string) => Promise<void>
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

/** Main / NDI outputs that are on right now (stage outputs don't count). */
function audienceOutputsOn(): boolean {
  return useBroadcastStore
    .getState()
    .outputs.some(
      (o) => o.enabled && (o.mode === "normal" || o.outputType === "ndi")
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
        peer.deviceId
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

  return () => {
    if (timer) clearTimeout(timer)
    unsubSession()
    unsubPolicy()
    unsubSchedule()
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

  const publishSnapshot = () => {
    const snapshot: SessionSnapshot = collab.buildSnapshot(activeSchedule())
    void gateway.publishSnapshot(snapshot).catch(() => {})
  }
  const publishLive = () => {
    const s = useScheduleStore.getState()
    const live: SessionLiveState = collab.buildLiveState(
      s.getActiveSchedule(),
      s.activeItemIndex,
      s.activeSlideIndex
    )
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
      if (snapshotTimer) clearTimeout(snapshotTimer)
      snapshotTimer = setTimeout(() => {
        snapshotTimer = null
        publishSnapshot()
      }, SNAPSHOT_DEBOUNCE_MS)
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

  const stopAdmin = wireAdminPublishing()

  return () => {
    if (snapshotTimer) clearTimeout(snapshotTimer)
    if (updateTimer) clearTimeout(updateTimer)
    unsubSchedule()
    unsubPolicy()
    stopAdmin()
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
  clientTeardown?.()
  clientTeardown = null
  const hostId = useCollabSessionStore.getState().client?.hostId ?? null
  useScheduleStore.setState((s) => ({
    schedules: collab.detachSessionSchedules(s.schedules, hostId, Date.now()),
  }))
  setClient({ status: "ended", end, admin: null })
}

function applySnapshot(payload: SessionSnapshot) {
  const client = useCollabSessionStore.getState().client
  if (!client?.hostId) return
  const host = { hostId: client.hostId, hostName: client.hostName ?? "" }
  const schedule = useScheduleStore.getState()
  const merged = collab.mergeSessionSchedule(
    schedule.schedules,
    payload.schedule,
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

function handleClientEvent(event: ClientEvent) {
  if (event.type === "connected") {
    setClient({ fingerprint: event.fingerprint })
    return
  }
  if (event.type === "disconnected") {
    const current = useCollabSessionStore.getState().client
    // A refusal or kick already explained the end; the close that follows it
    // shouldn't overwrite that reason.
    if (current?.status === "ended") return
    finishClient(
      event.reason.kind === "left"
        ? null
        : { kind: "disconnected", reason: event.reason }
    )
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
      })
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
      break
    case "admin":
      setClient({ admin: msg.payload })
      break
    case "snapshot":
      applySnapshot(msg.payload as SessionSnapshot)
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
      ])
      const { policy } = useCollabStore.getState()
      const info = await gateway.startHosting({
        port: collab.DEFAULT_COLLAB_PORT,
        sessionName: policy.sessionName,
        joinCode: policy.joinCode,
        discoverable: policy.discoverable,
      })
      set({ host: { info, peers: [], approvals: [] }, client: null })
      const stopPublishing = wireHostPublishing()
      const events = disposeEvents
      hostTeardown = () => {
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
    try {
      const unlisten = await gateway.onDiscoveredHosts((discovered) =>
        set({ discovered })
      )
      try {
        await gateway.startDiscovery()
      } catch (err) {
        unlisten()
        throw err
      }
      discoveryTeardown = unlisten
    } catch (err) {
      set({ discovering: false, error: message(err) })
    }
  },

  stopDiscovery: async () => {
    discoveryTeardown?.()
    discoveryTeardown = null
    set({ discovering: false, discovered: [] })
    await gateway.stopDiscovery().catch(() => {})
  },

  join: async (target, joinCode) => {
    if (get().busy) return
    if (get().host) {
      set({ error: "Stop hosting before joining another session." })
      return
    }
    const token = useEntitlementsStore.getState().licenseToken
    if (!token || !canUseCollaboration()) {
      set({ error: "Joining needs a paid licence on this machine." })
      return
    }
    if (audienceOutputsOn()) {
      set({
        error:
          "Turn off this machine's main and NDI outputs before joining. The host drives the audience screens.",
      })
      return
    }
    set({ busy: true, error: null })
    clientTeardown?.()
    clientTeardown = null
    try {
      const unlisten = await gateway.onClientEvent(handleClientEvent)
      const removeGate = setOutputGate(COLLABORATOR_OUTPUT_GATE)
      clientTeardown = () => {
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
        },
      })
      await gateway.join({
        target,
        joinCode: joinCode.trim(),
        licenceToken: token,
        userName: useAuthStore.getState().user?.name ?? null,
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

  cohostAction: async (action) => {
    if (!get().client?.admin) return
    await gateway.sendAdminAction(action).catch(() => {})
  },
}))

let discoveryTeardown: (() => void) | null = null
