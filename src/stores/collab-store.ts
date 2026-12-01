import { create } from "zustand"
import { load, type Store } from "@tauri-apps/plugin-store"

import * as collab from "@/lib/collab"
import type {
  ApprovalTimeout,
  CollabPolicy,
  CollabRole,
  EditingMode,
  GoLiveCategory,
  GoLiveRule,
  LiveEditingMode,
} from "@/types/collab"
import type { HostAddress, KnownHost } from "@/types/collab-session"

/**
 * The host's collaboration policy (Settings → Collaboration). Phase 1 holds
 * and persists the policy only; the session itself (hosting, joining,
 * connected devices) arrives with the networking layer. Every edit delegates
 * to `lib/collab` so the store stays a thin orchestrator.
 */

const COLLAB_FILE = "collab.json"
const SAVE_DEBOUNCE_MS = 500

type SessionSettings = Pick<
  CollabPolicy,
  "sessionName" | "discoverable" | "requireApprovalForNewDevices"
>

interface CollabState {
  policy: CollabPolicy
  /** Hosts this machine has joined, with their trusted certificates (TOFU). */
  knownHosts: Record<string, KnownHost>
  /**
   * Hosting was on when LumenLive last closed: start hosting again on the
   * next launch, so collaborators waiting to reconnect find the host back.
   */
  resumeHosting: boolean
  /**
   * The folder this machine shares with collaborators while hosting; null
   * means the media library folder.
   */
  sharedFolder: string | null

  updateSession: (patch: Partial<SessionSettings>) => void
  regenerateJoinCode: () => void
  setEditingMode: (mode: EditingMode) => void
  setLiveEditingMode: (mode: LiveEditingMode) => void
  setGoLiveRule: (category: GoLiveCategory, rule: GoLiveRule) => void
  setApprovalTimeout: (patch: Partial<ApprovalTimeout>) => void
  setUrgentPushEnabled: (enabled: boolean) => void
  setMediaSyncMaxMb: (mb: number) => void

  setDeviceRole: (deviceId: string, role: CollabRole) => void
  setDeviceUrgentPush: (deviceId: string, urgentPush: boolean) => void
  setDeviceBlocked: (deviceId: string, blocked: boolean) => void
  forgetDevice: (deviceId: string) => void
  /** Record when a device was last connected (as it leaves). */
  markDeviceSeen: (deviceId: string, now: number) => void
  /** Add or refresh a device the host just accepted. */
  recordDeviceSeen: (
    seen: { deviceId: string; name: string; userName: string | null },
    now: number
  ) => void
  /** Remember (or refresh) a host after joining it. */
  rememberHost: (
    host: {
      hostId: string
      name: string
      fingerprint: string
      address: HostAddress
    },
    now: number
  ) => void
  setResumeHosting: (resume: boolean) => void
  setSharedFolder: (path: string | null) => void
}

export const useCollabStore = create<CollabState>((set) => {
  /** Apply a pure policy edit; skip the write when it returned the same policy. */
  const edit = (fn: (policy: CollabPolicy) => CollabPolicy) =>
    set((s) => {
      const policy = fn(s.policy)
      return policy === s.policy ? s : { policy }
    })

  return {
    policy: collab.createDefaultPolicy(),

    updateSession: (patch) => edit((p) => ({ ...p, ...patch })),
    regenerateJoinCode: () =>
      edit((p) => ({ ...p, joinCode: collab.generateJoinCode() })),
    setEditingMode: (editingMode) => edit((p) => ({ ...p, editingMode })),
    setLiveEditingMode: (liveEditingMode) =>
      edit((p) => ({ ...p, liveEditingMode })),
    setGoLiveRule: (category, rule) =>
      edit((p) =>
        p.goLive[category] === rule
          ? p
          : { ...p, goLive: { ...p.goLive, [category]: rule } }
      ),
    setApprovalTimeout: (patch) =>
      edit((p) => ({
        ...p,
        approvalTimeout: {
          ...p.approvalTimeout,
          ...patch,
          seconds: collab.clampApprovalTimeout(
            patch.seconds ?? p.approvalTimeout.seconds
          ),
        },
      })),
    setUrgentPushEnabled: (urgentPushEnabled) =>
      edit((p) => ({ ...p, urgentPushEnabled })),
    setMediaSyncMaxMb: (mediaSyncMaxMb) =>
      edit((p) =>
        p.mediaSyncMaxMb === mediaSyncMaxMb ? p : { ...p, mediaSyncMaxMb }
      ),

    setDeviceRole: (deviceId, role) =>
      edit((p) => collab.setDeviceRole(p, deviceId, role)),
    setDeviceUrgentPush: (deviceId, urgentPush) =>
      edit((p) => collab.setDeviceUrgentPush(p, deviceId, urgentPush)),
    setDeviceBlocked: (deviceId, blocked) =>
      edit((p) => collab.setDeviceBlocked(p, deviceId, blocked)),
    forgetDevice: (deviceId) => edit((p) => collab.forgetDevice(p, deviceId)),
    markDeviceSeen: (deviceId, now) =>
      edit((p) => collab.markDeviceSeen(p, deviceId, now)),
    recordDeviceSeen: (seen, now) =>
      edit((p) => collab.recordDeviceSeen(p, seen, now)),

    knownHosts: {},
    resumeHosting: false,
    rememberHost: (host, now) =>
      set((s) => ({
        knownHosts: collab.rememberHost(s.knownHosts, host, now),
      })),
    setResumeHosting: (resumeHosting) =>
      set((s) => (s.resumeHosting === resumeHosting ? s : { resumeHosting })),
    sharedFolder: null,
    setSharedFolder: (sharedFolder) =>
      set((s) => (s.sharedFolder === sharedFolder ? s : { sharedFolder })),
  }
})

// ── Persistence via tauri-plugin-store ──

let tauriStore: Store | null = null
let hydrationPromise: Promise<void> | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null
let pendingSave: Promise<void> = Promise.resolve()

async function getStore(): Promise<Store> {
  if (!tauriStore) {
    tauriStore = await load(COLLAB_FILE, { autoSave: false, defaults: {} })
  }
  return tauriStore
}

async function persistPolicy(policy: CollabPolicy): Promise<void> {
  try {
    const store = await getStore()
    await store.set("policy", policy)
    await store.save()
  } catch {
    console.warn("[collab] failed to persist collaboration policy")
  }
}

async function persistMachineState(state: CollabState): Promise<void> {
  try {
    const store = await getStore()
    await store.set("knownHosts", state.knownHosts)
    await store.set("resumeHosting", state.resumeHosting)
    await store.set("sharedFolder", state.sharedFolder)
    await store.save()
  } catch {
    console.warn("[collab] failed to persist collaboration state")
  }
}

/**
 * Load the persisted policy (normalized, so an older or damaged file still
 * yields a complete policy), then save every later change, debounced. A first
 * run saves the fresh defaults straight away so the join code stays stable
 * across restarts.
 */
export function hydrateCollab(): Promise<void> {
  if (hydrationPromise) return hydrationPromise
  hydrationPromise = (async () => {
    try {
      const store = await getStore()
      const raw = await store.get("policy")
      if (raw === undefined) {
        await persistPolicy(useCollabStore.getState().policy)
      } else {
        useCollabStore.setState({ policy: collab.normalizePolicy(raw) })
      }
      useCollabStore.setState({
        knownHosts: collab.normalizeKnownHosts(await store.get("knownHosts")),
        resumeHosting: (await store.get("resumeHosting")) === true,
        sharedFolder: await (async () => {
          const v = await store.get("sharedFolder")
          return typeof v === "string" && v !== "" ? v : null
        })(),
      })
    } catch {
      console.warn(
        "[collab] failed to load collaboration policy, using defaults"
      )
    }

    useCollabStore.subscribe((state, prev) => {
      if (
        state.knownHosts !== prev.knownHosts ||
        state.resumeHosting !== prev.resumeHosting ||
        state.sharedFolder !== prev.sharedFolder
      ) {
        // Rare and small: saved at once (a crash right after joining must
        // not lose the trusted certificate).
        pendingSave = pendingSave.then(() =>
          persistMachineState(useCollabStore.getState())
        )
      }
      if (state.policy === prev.policy) return
      if (saveTimer) clearTimeout(saveTimer)
      saveTimer = setTimeout(() => {
        saveTimer = null
        pendingSave = pendingSave.then(() =>
          persistPolicy(useCollabStore.getState().policy)
        )
      }, SAVE_DEBOUNCE_MS)
    })
  })()
  return hydrationPromise
}
