import type { CollabPolicy, CollabRole, DeviceRecord } from "@/types/collab"
import type {
  AdminAction,
  AdminState,
  EditRequest,
  GoLiveRequest,
  JoinRequestEvent,
  PeerInfo,
} from "@/types/collab-session"
import type { ServiceSchedule } from "@/types/schedule"

import { findDevice } from "./devices"
import { isExcludedForService } from "./policy"

/**
 * Co-hosts: collaborators trusted to run the session when the host is busy or
 * away. They answer join, edit and go-live requests, and manage devices,
 * from their own machine.
 * The host re-checks every co-host action here before applying it — the
 * collaborator's UI is only a convenience.
 *
 * Limits, so co-hosts can't override each other or escalate:
 *  - a co-host can't change itself or another co-host
 *  - a co-host can't make anyone a co-host (only the host can)
 */

/** Roles a co-host may hand out. */
export const COHOST_ASSIGNABLE_ROLES: readonly CollabRole[] = [
  "viewer",
  "editor",
  "operator",
]

const ROLES: readonly CollabRole[] = ["viewer", "editor", "operator", "cohost"]

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

/**
 * Validate an action that arrived over the network. Anything malformed is
 * `null` and ignored.
 */
export function parseAdminAction(raw: unknown): AdminAction | null {
  if (!isRecord(raw)) return null
  const str = (k: string) =>
    typeof raw[k] === "string" && raw[k] !== "" ? (raw[k] as string) : null
  const bool = (k: string) =>
    typeof raw[k] === "boolean" ? (raw[k] as boolean) : null
  switch (raw.type) {
    case "approve":
    case "decline": {
      const connId = str("connId")
      return connId ? { type: raw.type, connId } : null
    }
    case "setRole": {
      const deviceId = str("deviceId")
      const role = str("role") as CollabRole | null
      return deviceId && role && ROLES.includes(role)
        ? { type: "setRole", deviceId, role }
        : null
    }
    case "setBlocked": {
      const deviceId = str("deviceId")
      const blocked = bool("blocked")
      return deviceId && blocked !== null
        ? { type: "setBlocked", deviceId, blocked }
        : null
    }
    case "setExcluded": {
      const deviceId = str("deviceId")
      const excluded = bool("excluded")
      return deviceId && excluded !== null
        ? { type: "setExcluded", deviceId, excluded }
        : null
    }
    case "approveEdit":
    case "declineEdit":
    case "approveLive":
    case "declineLive": {
      const requestId = str("requestId")
      return requestId ? { type: raw.type, requestId } : null
    }
    default:
      return null
  }
}

/** Whether `actor` (a co-host) may change `target`'s role, block or exclusion. */
export function canManageDevice(
  actor: DeviceRecord | undefined,
  target: DeviceRecord | undefined
): boolean {
  if (!actor || actor.blocked || actor.role !== "cohost") return false
  if (!target || target.deviceId === actor.deviceId) return false
  return target.role !== "cohost"
}

export type AdminAuthorization = { ok: true } | { ok: false; reason: string }

/** May the device `actorDeviceId` take `action` under `policy`? */
export function authorizeAdminAction(
  policy: CollabPolicy,
  actorDeviceId: string,
  action: AdminAction
): AdminAuthorization {
  const actor = findDevice(policy, actorDeviceId)
  if (!actor || actor.blocked || actor.role !== "cohost") {
    return { ok: false, reason: "not-cohost" }
  }
  if (
    action.type === "approve" ||
    action.type === "decline" ||
    action.type === "approveEdit" ||
    action.type === "declineEdit" ||
    action.type === "approveLive" ||
    action.type === "declineLive"
  ) {
    return { ok: true }
  }
  if (!canManageDevice(actor, findDevice(policy, action.deviceId))) {
    return { ok: false, reason: "not-manageable" }
  }
  if (
    action.type === "setRole" &&
    !COHOST_ASSIGNABLE_ROLES.includes(action.role)
  ) {
    return { ok: false, reason: "role-not-assignable" }
  }
  return { ok: true }
}

/**
 * What one co-host sees: devices waiting for approval, edits waiting for
 * approval (except its own), and every known device, each marked with whether
 * this co-host may manage it.
 */
export function buildAdminState(
  policy: CollabPolicy,
  peers: readonly Pick<PeerInfo, "deviceId" | "status">[],
  approvals: readonly JoinRequestEvent[],
  activeSchedule: ServiceSchedule | undefined,
  actorDeviceId: string,
  editRequests: readonly EditRequest[] = [],
  liveRequests: readonly GoLiveRequest[] = []
): AdminState {
  const actor = findDevice(policy, actorDeviceId)
  const connected = new Set(
    peers.filter((p) => p.status === "accepted").map((p) => p.deviceId)
  )
  return {
    serviceName: activeSchedule?.name ?? null,
    approvals: approvals.map((a) => ({
      connId: a.connId,
      deviceName: a.deviceName,
      userName: a.userName,
    })),
    devices: policy.devices.map((d) => ({
      deviceId: d.deviceId,
      name: d.name,
      userName: d.userName,
      role: d.role,
      blocked: d.blocked,
      excluded: isExcludedForService(activeSchedule, d.deviceId),
      connected: connected.has(d.deviceId),
      manageable: canManageDevice(actor, d),
    })),
    editRequests: editRequests
      .filter((r) => r.deviceId !== actorDeviceId)
      .map((r) => ({
        requestId: r.requestId,
        name: r.name,
        summary: r.summary,
        expiresAt: r.expiresAt,
      })),
    liveRequests: liveRequests
      .filter((r) => r.deviceId !== actorDeviceId)
      .map((r) => ({
        requestId: r.requestId,
        name: r.name,
        summary: r.summary,
        expiresAt: r.expiresAt,
      })),
  }
}
