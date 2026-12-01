/**
 * Collaboration: several licensed LumenLive machines operating one service
 * schedule over the local network. One machine is the HOST (owns the outputs
 * and the authoritative schedule); the others are COLLABORATORS that join it.
 *
 * These types describe the host's policy — who may edit, who may go live with
 * what, and which devices may connect. The host is the only place the policy
 * is enforced; collaborators evaluate it purely to grey out controls.
 */

/**
 * What a connected device may do. Roles are presets; the per-device
 * {@link DeviceRecord.urgentPush} flag and the go-live table refine them.
 *  - viewer:   follows the schedule and the live slide, changes nothing
 *  - editor:   edits the schedule (subject to the editing rules), never goes live
 *  - operator: editor + goes live, subject to the go-live table
 *  - cohost:   bypasses every rule and may answer approval requests
 */
export type CollabRole = "viewer" | "editor" | "operator" | "cohost"

/** How the host treats a collaborator going live with one category of content. */
export type GoLiveRule = "allowed" | "approval" | "blocked"

/**
 * Content categories the go-live table is keyed by. Mostly one per schedule
 * item type, plus the two non-item actions (alerts and clearing the output).
 */
export type GoLiveCategory =
  | "scripture"
  | "song"
  | "slide"
  | "media"
  | "web"
  | "lexicon"
  | "alert"
  | "clear"

/** Who may edit the schedule at all. */
export type EditingMode = "host-only" | "collaborators"

/**
 * How editing behaves while the service is live:
 *  - locked:        collaborators can't edit (view + follow only)
 *  - host-approves: each collaborator change becomes a request to the host
 *  - free:          edits apply as normal
 */
export type LiveEditingMode = "locked" | "host-approves" | "free"

/** What happens to a pending request the host hasn't answered in time. */
export interface ApprovalTimeout {
  seconds: number
  onTimeout: "deny" | "approve"
}

/** A device the host has seen, keyed by its licence machine id. */
export interface DeviceRecord {
  /** The device's licence machine id (the `mid` its licence is locked to). */
  deviceId: string
  /** Computer name the device reported, e.g. "Media PC". */
  name: string
  /** Signed-in user's display name, when known. */
  userName: string | null
  role: CollabRole
  /** May push content that normally needs approval, without waiting. */
  urgentPush: boolean
  /** Permanently refused until the host unblocks it. */
  blocked: boolean
  /** Unix ms of the last time the device was connected; `null` if never. */
  lastSeenAt: number | null
}

/** The host's full collaboration policy, persisted on the host machine. */
export interface CollabPolicy {
  /** Shown to collaborators when they discover / join the session. */
  sessionName: string
  /** Six-digit code collaborators type to join. */
  joinCode: string
  /** Announce the session on the local network (mDNS). */
  discoverable: boolean
  /** New devices wait for the host to approve them before joining. */
  requireApprovalForNewDevices: boolean
  editingMode: EditingMode
  liveEditingMode: LiveEditingMode
  goLive: Record<GoLiveCategory, GoLiveRule>
  approvalTimeout: ApprovalTimeout
  /** Master switch for per-device urgent push. */
  urgentPushEnabled: boolean
  /**
   * Largest media file a collaborator's item may copy to the host, in MB
   * (0 = no limit). Bigger files stay "too large" and can't go live.
   */
  mediaSyncMaxMb: number
  devices: DeviceRecord[]
}

/** Runtime facts the rules depend on, supplied by the caller. */
export interface CollabContext {
  /** The service is live (output on air). */
  isServiceLive: boolean
}

/** Outcome of a permission check. */
export type EditDecision = "allow" | "request" | "deny"

/**
 * Outcome of a go-live check. `urgent` means "allowed, but only because the
 * device has urgent push" — the host logs it and offers an undo.
 */
export type GoLiveDecision = "allow" | "request" | "deny" | "urgent"

/** Why a device was refused when joining. */
export type JoinRefusal =
  | "blocked"
  | "excluded-for-service"
  | "no-licence"
  | "no-collaboration-feature"
  | "different-team"

/** Result of the join check: either accepted (possibly pending approval) or refused. */
export type JoinDecision =
  { ok: true; needsApproval: boolean } | { ok: false; reason: JoinRefusal }
