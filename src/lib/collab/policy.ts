import type {
  CollabContext,
  CollabPolicy,
  CollabRole,
  DeviceRecord,
  EditDecision,
  GoLiveCategory,
  GoLiveDecision,
  GoLiveRule,
  JoinDecision,
} from "@/types/collab"
import type { EditingRules } from "@/types/collab-session"
import type { ScheduleItem, ServiceSchedule } from "@/types/schedule"

import { DEFAULT_MEDIA_SYNC_MB } from "./media"

/**
 * The collaboration permission rules. Every decision the host makes about a
 * collaborator — may it edit, may it go live with this, may it join — goes
 * through one of these functions, so the rules live in exactly one place and
 * the test grid covers them all. Collaborators call the same functions only
 * to grey out controls; the host's answer is the one that counts.
 */

/** Every go-live category, in the order the settings table lists them. */
export const GO_LIVE_CATEGORIES: readonly GoLiveCategory[] = [
  "scripture",
  "song",
  "slide",
  "lexicon",
  "media",
  "web",
  "alert",
  "clear",
]

/**
 * Defaults lean towards "the host stays in charge, but an important verse is
 * never blocked": scripture and clearing the screen go straight out, words on
 * screen need approval, and media/web (the easiest to get badly wrong live)
 * are host-only.
 */
export const DEFAULT_GO_LIVE: Readonly<Record<GoLiveCategory, GoLiveRule>> = {
  scripture: "allowed",
  song: "approval",
  slide: "approval",
  lexicon: "approval",
  media: "blocked",
  web: "blocked",
  alert: "approval",
  clear: "allowed",
}

export const JOIN_CODE_LENGTH = 6

/** Bounds for the approval timeout the host can pick, in seconds. */
export const MIN_APPROVAL_TIMEOUT_S = 5
export const MAX_APPROVAL_TIMEOUT_S = 120
const DEFAULT_APPROVAL_TIMEOUT_S = 15

/**
 * A fresh six-digit join code. Uses the platform CSPRNG with rejection
 * sampling so every digit is uniform — the code is the first gate a joiner
 * passes, so it must not be guessable from `Math.random`. `randomBytes` is
 * injectable for tests.
 */
export function generateJoinCode(
  randomBytes: (n: number) => Uint8Array = (n) =>
    crypto.getRandomValues(new Uint8Array(n))
): string {
  let code = ""
  while (code.length < JOIN_CODE_LENGTH) {
    for (const byte of randomBytes(JOIN_CODE_LENGTH)) {
      // 250 is the largest multiple of 10 ≤ 256; bytes above it would bias
      // the low digits, so they're discarded.
      if (byte < 250 && code.length < JOIN_CODE_LENGTH)
        code += String(byte % 10)
    }
  }
  return code
}

export function isValidJoinCode(code: string): boolean {
  return new RegExp(`^\\d{${JOIN_CODE_LENGTH}}$`).test(code)
}

export function clampApprovalTimeout(seconds: number): number {
  if (!Number.isFinite(seconds)) return DEFAULT_APPROVAL_TIMEOUT_S
  return Math.min(
    MAX_APPROVAL_TIMEOUT_S,
    Math.max(MIN_APPROVAL_TIMEOUT_S, Math.round(seconds))
  )
}

export function createDefaultPolicy(
  joinCode: string = generateJoinCode()
): CollabPolicy {
  return {
    sessionName: "",
    joinCode,
    discoverable: true,
    requireApprovalForNewDevices: true,
    editingMode: "collaborators",
    liveEditingMode: "locked",
    goLive: { ...DEFAULT_GO_LIVE },
    approvalTimeout: { seconds: DEFAULT_APPROVAL_TIMEOUT_S, onTimeout: "deny" },
    urgentPushEnabled: false,
    mediaSyncMaxMb: DEFAULT_MEDIA_SYNC_MB,
    devices: [],
  }
}

/**
 * The go-live category for a schedule item, or `null` for items that never go
 * live on their own (section headers).
 */
export function categoryForItem(item: ScheduleItem): GoLiveCategory | null {
  switch (item.type) {
    case "header":
      return null
    case "scripture":
    case "song":
    case "slide":
    case "lexicon":
    case "media":
    case "web":
      return item.type
  }
}

/**
 * May this device put `category` on the output right now?
 *
 * Order matters: a blocked device is refused before anything else; a co-host
 * skips the table entirely; viewers and editors never go live; then the table
 * decides, with urgent push turning "approval" into an immediate (logged,
 * undoable) push. Urgent push never overrides "blocked" — "Not allowed" means
 * not allowed.
 */
export function decideGoLive(
  policy: CollabPolicy,
  device: DeviceRecord,
  category: GoLiveCategory
): GoLiveDecision {
  if (device.blocked) return "deny"
  if (device.role === "cohost") return "allow"
  if (device.role !== "operator") return "deny"
  switch (policy.goLive[category]) {
    case "blocked":
      return "deny"
    case "allowed":
      return "allow"
    case "approval":
      return policy.urgentPushEnabled && device.urgentPush
        ? "urgent"
        : "request"
  }
}

/**
 * May this device change the schedule right now?
 *
 * A co-host always may. Otherwise "host only" shuts editing off for everyone,
 * viewers never edit, and while the service is live the live-editing mode
 * decides whether a change is refused, sent to the host for approval, or
 * applied.
 */
export function canEdit(
  policy: CollabPolicy,
  device: DeviceRecord,
  ctx: CollabContext
): EditDecision {
  if (device.blocked) return "deny"
  return canEditUnder(device.role, editingRulesFor(policy, ctx))
}

/** The part of the policy (and the moment) that editing depends on. */
export function editingRulesFor(
  policy: CollabPolicy,
  ctx: CollabContext
): EditingRules {
  return {
    mode: policy.editingMode,
    liveMode: policy.liveEditingMode,
    serviceLive: ctx.isServiceLive,
  }
}

/**
 * {@link canEdit} for a role under the given rules. The host broadcasts its
 * {@link EditingRules}, so a collaborator (which never sees the host's full
 * policy) can grey out its controls with the same logic.
 */
export function canEditUnder(
  role: CollabRole,
  rules: EditingRules
): EditDecision {
  if (role === "cohost") return "allow"
  if (rules.mode === "host-only") return "deny"
  if (role === "viewer") return "deny"
  if (!rules.serviceLive) return "allow"
  switch (rules.liveMode) {
    case "locked":
      return "deny"
    case "host-approves":
      return "request"
    case "free":
      return "allow"
  }
}

/** What an unanswered approval request turns into once the timeout passes. */
export function timeoutDecision(policy: CollabPolicy): "allow" | "deny" {
  return policy.approvalTimeout.onTimeout === "approve" ? "allow" : "deny"
}

/** Whether the host removed `deviceId` for this one service. */
export function isExcludedForService(
  schedule: ServiceSchedule | null | undefined,
  deviceId: string
): boolean {
  return schedule?.excludedDeviceIds?.includes(deviceId) ?? false
}

/**
 * Add or remove `deviceId` from a schedule's per-service exclusions. Returns
 * the same schedule object when nothing changes, so stores can skip the write.
 */
export function setExcludedForService(
  schedule: ServiceSchedule,
  deviceId: string,
  excluded: boolean
): ServiceSchedule {
  const current = schedule.excludedDeviceIds ?? []
  if (current.includes(deviceId) === excluded) return schedule
  const next = excluded
    ? [...current, deviceId]
    : current.filter((id) => id !== deviceId)
  return { ...schedule, excludedDeviceIds: next }
}

/** What the host learned from a joiner's licence token. */
export interface JoinLicence {
  /** Signature, expiry and machine id all verified. */
  valid: boolean
  /** The licence includes the `collaboration` feature. */
  hasCollaboration: boolean
  /**
   * The team (organization) the licence seat belongs to, or `null` for an
   * individual licence. Individual licences may join any host; team seats
   * only their own team's host.
   */
  teamOrgId: string | null
}

export interface JoinRequest {
  deviceId: string
  licence: JoinLicence
  /** The host's team, or `null` when the host is on an individual licence. */
  hostOrgId: string | null
  /** The schedule live on the host, for per-service exclusions. */
  activeSchedule: ServiceSchedule | null
}

/**
 * May this device join? Checked after the join code. A blocked device is
 * refused first (so a blocked device learns nothing about its licence), then
 * the licence, then the per-service exclusion. Accepted devices the host has
 * never seen wait for approval when the host asked for that.
 */
export function canJoin(policy: CollabPolicy, req: JoinRequest): JoinDecision {
  const known = policy.devices.find((d) => d.deviceId === req.deviceId)
  if (known?.blocked) return { ok: false, reason: "blocked" }
  if (!req.licence.valid) return { ok: false, reason: "no-licence" }
  if (!req.licence.hasCollaboration) {
    return { ok: false, reason: "no-collaboration-feature" }
  }
  if (
    req.licence.teamOrgId !== null &&
    req.licence.teamOrgId !== req.hostOrgId
  ) {
    return { ok: false, reason: "different-team" }
  }
  if (isExcludedForService(req.activeSchedule, req.deviceId)) {
    return { ok: false, reason: "excluded-for-service" }
  }
  return {
    ok: true,
    needsApproval: !known && policy.requireApprovalForNewDevices,
  }
}
