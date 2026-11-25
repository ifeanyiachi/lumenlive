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

  updateSession: (patch: Partial<SessionSettings>) => void
  regenerateJoinCode: () => void
  setEditingMode: (mode: EditingMode) => void
  setLiveEditingMode: (mode: LiveEditingMode) => void
  setGoLiveRule: (category: GoLiveCategory, rule: GoLiveRule) => void
  setApprovalTimeout: (patch: Partial<ApprovalTimeout>) => void
  setUrgentPushEnabled: (enabled: boolean) => void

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
    } catch {
      console.warn(
        "[collab] failed to load collaboration policy, using defaults"
      )
    }

    useCollabStore.subscribe((state, prev) => {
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
