import type { CollabPolicy, JoinDecision } from "@/types/collab"
import type {
  PeerInfo,
  Resolution,
  SessionLiveState,
  SessionSnapshot,
  WireLicence,
} from "@/types/collab-session"
import type { ServiceSchedule } from "@/types/schedule"

import { DEFAULT_DEVICE_ROLE, findDevice } from "./devices"
import { isExcludedForService, type JoinLicence } from "./policy"

/**
 * Pure helpers for running a session: what the host publishes, how a verified
 * licence feeds the join rules, and which connected peers the current policy
 * no longer allows.
 */

/** The licence feature that unlocks collaboration (host and joiners alike). */
export const COLLABORATION_FEATURE = "collaboration"

/**
 * The wire protocol version (`crates/collab/src/protocol.rs`
 * `PROTOCOL_VERSION`). The relay enforces it; the app only uses it to label
 * registry entries.
 */
export const COLLAB_PROTOCOL_VERSION = 2

/** Default port the host tries first (falls back to any free port). */
export const DEFAULT_COLLAB_PORT = 47613

/**
 * Does a licence include collaboration? LumenBO doesn't issue the feature yet;
 * `allowPaidWithoutFeature` (dev builds only) treats any valid paid licence as
 * having it so the feature can be exercised before the backend ships.
 */
export function licenceHasCollaboration(
  licence: { valid: boolean; tier: string | null; features: readonly string[] },
  allowPaidWithoutFeature: boolean
): boolean {
  if (!licence.valid) return false
  if (licence.features.includes(COLLABORATION_FEATURE)) return true
  return (
    allowPaidWithoutFeature && licence.tier !== null && licence.tier !== "free"
  )
}

export function joinLicenceFromWire(
  wire: WireLicence,
  allowPaidWithoutFeature: boolean
): JoinLicence {
  return {
    valid: wire.valid,
    hasCollaboration: licenceHasCollaboration(wire, allowPaidWithoutFeature),
    teamOrgId: wire.teamOrgId,
  }
}

/** Turn the join rules' answer into the relay's resolution for this peer. */
export function resolutionFor(
  decision: JoinDecision,
  policy: CollabPolicy,
  deviceId: string
): Resolution {
  if (!decision.ok) return { kind: "refuse", reason: decision.reason }
  if (decision.needsApproval) return { kind: "pending" }
  return {
    kind: "accept",
    role: findDevice(policy, deviceId)?.role ?? DEFAULT_DEVICE_ROLE,
  }
}

/**
 * The shared schedule as collaborators should see it: host-only data
 * (per-service device exclusions, its own collaboration origin) stripped.
 */
export function buildSnapshot(
  schedule: ServiceSchedule | undefined
): SessionSnapshot {
  if (!schedule) return { schedule: null }
  const { excludedDeviceIds: _excluded, collab: _origin, ...shared } = schedule
  return { schedule: shared }
}

/** What's live, addressed by item id so it survives reordering. */
export function buildLiveState(
  schedule: ServiceSchedule | undefined,
  activeItemIndex: number | null,
  activeSlideIndex: number | null
): SessionLiveState {
  const item =
    schedule && activeItemIndex !== null
      ? schedule.items[activeItemIndex]
      : undefined
  return {
    scheduleId: schedule?.id ?? null,
    itemId: item?.id ?? null,
    slideIndex: item ? activeSlideIndex : null,
  }
}

/**
 * Where the host's live item sits in the collaborator's copy, or null when it
 * isn't in that schedule (or nothing is live).
 */
export function liveIndices(
  schedule: ServiceSchedule | undefined,
  live: SessionLiveState
): { itemIndex: number; slideIndex: number | null } | null {
  if (!schedule || live.itemId === null) return null
  const itemIndex = schedule.items.findIndex((i) => i.id === live.itemId)
  return itemIndex < 0 ? null : { itemIndex, slideIndex: live.slideIndex }
}

/**
 * Connected peers the policy no longer allows: blocked devices, and devices
 * removed for the service that is now active.
 */
export function peersToRemove(
  policy: CollabPolicy,
  peers: readonly Pick<PeerInfo, "connId" | "deviceId">[],
  activeSchedule: ServiceSchedule | undefined
): { connId: string; reason: "blocked" | "excluded-for-service" }[] {
  const out: { connId: string; reason: "blocked" | "excluded-for-service" }[] =
    []
  for (const peer of peers) {
    if (findDevice(policy, peer.deviceId)?.blocked) {
      out.push({ connId: peer.connId, reason: "blocked" })
    } else if (isExcludedForService(activeSchedule, peer.deviceId)) {
      out.push({ connId: peer.connId, reason: "excluded-for-service" })
    }
  }
  return out
}

/** Accepted peers whose role in the policy differs from the role they hold. */
export function roleChanges(
  policy: CollabPolicy,
  peers: readonly Pick<PeerInfo, "connId" | "deviceId" | "status" | "role">[]
): { connId: string; role: string }[] {
  const out: { connId: string; role: string }[] = []
  for (const peer of peers) {
    if (peer.status !== "accepted") continue
    const role = findDevice(policy, peer.deviceId)?.role
    if (role && role !== peer.role) out.push({ connId: peer.connId, role })
  }
  return out
}
