import type {
  CollabPolicy,
  CollabRole,
  DeviceRecord,
  EditingMode,
  GoLiveRule,
  LiveEditingMode,
} from "@/types/collab"

import {
  clampApprovalTimeout,
  createDefaultPolicy,
  GO_LIVE_CATEGORIES,
  isValidJoinCode,
} from "./policy"

/**
 * Turn whatever was persisted in `collab.json` into a complete, valid policy.
 * Field by field: anything missing or malformed falls back to the default, so
 * a file written by an older (or newer) build, or hand-edited, never crashes
 * hydration or leaves the settings UI with holes. Unknown keys are dropped.
 */

const ROLES: readonly CollabRole[] = ["viewer", "editor", "operator", "cohost"]
const RULES: readonly GoLiveRule[] = ["allowed", "approval", "blocked"]
const EDITING: readonly EditingMode[] = ["host-only", "collaborators"]
const LIVE_EDITING: readonly LiveEditingMode[] = [
  "locked",
  "host-approves",
  "free",
]

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

function oneOf<T extends string>(
  v: unknown,
  allowed: readonly T[],
  fallback: T
): T {
  return allowed.includes(v as T) ? (v as T) : fallback
}

function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === "boolean" ? v : fallback
}

function normalizeDevice(raw: unknown): DeviceRecord | null {
  if (!isRecord(raw)) return null
  if (typeof raw.deviceId !== "string" || raw.deviceId === "") return null
  return {
    deviceId: raw.deviceId,
    name: typeof raw.name === "string" ? raw.name : "",
    userName: typeof raw.userName === "string" ? raw.userName : null,
    role: oneOf(raw.role, ROLES, "operator"),
    urgentPush: bool(raw.urgentPush, false),
    blocked: bool(raw.blocked, false),
    lastSeenAt:
      typeof raw.lastSeenAt === "number" && Number.isFinite(raw.lastSeenAt)
        ? raw.lastSeenAt
        : null,
  }
}

export function normalizePolicy(
  raw: unknown,
  defaults: CollabPolicy = createDefaultPolicy()
): CollabPolicy {
  if (!isRecord(raw)) return defaults

  const rawGoLive = isRecord(raw.goLive) ? raw.goLive : {}
  const goLive = { ...defaults.goLive }
  for (const category of GO_LIVE_CATEGORIES) {
    goLive[category] = oneOf(rawGoLive[category], RULES, goLive[category])
  }

  const rawTimeout = isRecord(raw.approvalTimeout) ? raw.approvalTimeout : {}

  // Keep the first record per device id, so a duplicated entry can't make the
  // same device appear twice with conflicting roles.
  const seen = new Set<string>()
  const devices: DeviceRecord[] = []
  for (const entry of Array.isArray(raw.devices) ? raw.devices : []) {
    const device = normalizeDevice(entry)
    if (device && !seen.has(device.deviceId)) {
      seen.add(device.deviceId)
      devices.push(device)
    }
  }

  return {
    sessionName:
      typeof raw.sessionName === "string"
        ? raw.sessionName
        : defaults.sessionName,
    joinCode:
      typeof raw.joinCode === "string" && isValidJoinCode(raw.joinCode)
        ? raw.joinCode
        : defaults.joinCode,
    discoverable: bool(raw.discoverable, defaults.discoverable),
    requireApprovalForNewDevices: bool(
      raw.requireApprovalForNewDevices,
      defaults.requireApprovalForNewDevices
    ),
    editingMode: oneOf(raw.editingMode, EDITING, defaults.editingMode),
    liveEditingMode: oneOf(
      raw.liveEditingMode,
      LIVE_EDITING,
      defaults.liveEditingMode
    ),
    goLive,
    approvalTimeout: {
      seconds:
        typeof rawTimeout.seconds === "number"
          ? clampApprovalTimeout(rawTimeout.seconds)
          : defaults.approvalTimeout.seconds,
      onTimeout: oneOf(
        rawTimeout.onTimeout,
        ["deny", "approve"] as const,
        defaults.approvalTimeout.onTimeout
      ),
    },
    urgentPushEnabled: bool(raw.urgentPushEnabled, defaults.urgentPushEnabled),
    mediaSyncMaxMb:
      typeof raw.mediaSyncMaxMb === "number" &&
      Number.isInteger(raw.mediaSyncMaxMb) &&
      raw.mediaSyncMaxMb >= 0
        ? raw.mediaSyncMaxMb
        : defaults.mediaSyncMaxMb,
    devices,
  }
}
