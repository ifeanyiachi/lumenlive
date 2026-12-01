import type { AlertTemplate } from "./alert"
import type { LiveMedia, LiveWeb, VerseRenderData } from "./broadcast"
import type {
  CollabRole,
  EditingMode,
  GoLiveCategory,
  LiveEditingMode,
} from "./collab"
import type { ServiceSchedule } from "./schedule"
import type { Presentation, Slide } from "./slide"
import type { Song } from "./song"
import type { Theme } from "./theme"
import type { ScheduleOp, ScheduleOpType } from "./schedule-ops"

/**
 * Collaboration session types: what travels between the host app, the Rust
 * relay (`crates/collab`, `commands/collab.rs`) and collaborators. Field names
 * mirror the Rust serde output exactly; change both sides together.
 */

/** A usable local address of the host (`crates/collab/src/net.rs`). */
export interface LanAddress {
  interface: string
  ip: string
  likelyVirtual: boolean
  private: boolean
}

export interface ConnectCode extends LanAddress {
  code: string
}

export interface HostStarted {
  port: number
  hostId: string
  /** Full SHA-256 certificate fingerprint, lowercase hex. */
  fingerprint: string
  /** One per usable address, best first. */
  connectCodes: ConnectCode[]
  discoverable: boolean
  /** Why announcing on the network failed, when it was requested. */
  discoveryError: string | null
}

/** What the host verified about a joiner's licence. */
export interface WireLicence {
  valid: boolean
  reason: string
  tier: string | null
  features: string[]
  /** Always null until LumenBO adds the organization claim to tokens. */
  teamOrgId: string | null
}

/** A joiner that passed the join code + licence gate. */
export interface JoinRequestEvent {
  connId: string
  deviceId: string
  deviceName: string
  userName: string | null
  remoteIp: string
  licence: WireLicence
}

export type PeerStatus = "awaiting" | "pending" | "accepted"

export interface PeerInfo {
  connId: string
  deviceId: string
  deviceName: string
  userName: string | null
  remoteIp: string
  status: PeerStatus
  role: string | null
}

export type Resolution =
  | { kind: "accept"; role: string }
  | { kind: "pending" }
  | { kind: "refuse"; reason: RefusalReason }

/** Rust `RefusalReason` (kebab-case). */
export type RefusalReason =
  | "protocol"
  | "wrong-code"
  | "rate-limited"
  | "no-licence"
  | "no-collaboration-feature"
  | "different-team"
  | "blocked"
  | "excluded-for-service"
  | "declined"
  | "full"

export interface DiscoveredHost {
  hostId: string
  sessionName: string
  addresses: string[]
  port: number
  fingerprint: string
  protocolVersion: number
}

/** Where a host was reachable. */
export interface HostAddress {
  ip: string
  port: number
}

/**
 * A host this machine has joined before (persisted). Its fingerprint is
 * trusted from then on: reconnecting only ever connects to that certificate,
 * and a host announcing the same id with another certificate is flagged.
 */
export interface KnownHost {
  hostId: string
  name: string
  /** Full SHA-256 certificate fingerprint, lowercase hex. */
  fingerprint: string
  /** Most recent first. */
  addresses: HostAddress[]
  lastJoinedAt: number
}

export type JoinTarget =
  | { kind: "code"; code: string }
  | { kind: "discovered"; ip: string; port: number; fingerprint: string }

/** Rust `HostMsg`, as forwarded to a collaborator. */
export type HostMsg =
  | { type: "welcome"; hostId: string; sessionName: string; role: string }
  | { type: "pending" }
  | { type: "refused"; reason: RefusalReason }
  | { type: "snapshot"; seq: number; payload: unknown }
  | { type: "live"; seq: number; payload: unknown }
  | { type: "role"; role: string }
  | { type: "ping"; nonce: number }
  | { type: "kicked"; reason: string }
  | { type: "admin"; payload: AdminState | null }
  | {
      type: "opResult"
      payload: OpResult | LiveResult | UploadResult | ThumbsResult
    }
  | { type: "presence"; seq: number; payload: SessionPresence }
  | { type: "resources"; seq: number; payload: SessionResources }
  | { type: "catalog"; seq: number; payload: SharedCatalog }

/** Rust `client::Disconnect`. */
export type Disconnect =
  | { kind: "unreachable"; message: string }
  | { kind: "certificate-mismatch" }
  | { kind: "handshake"; message: string }
  | { kind: "closed" }
  | { kind: "timed-out" }
  | { kind: "left" }

/** The `collab:client` event stream. */
export type ClientEvent =
  /** TLS is up: the host's full fingerprint and the address that answered. */
  | { type: "connected"; fingerprint: string; ip: string; port: number }
  | { type: "message"; message: HostMsg }
  | { type: "disconnected"; reason: Disconnect }

export interface NetworkProfile {
  name: string
  interfaceAlias: string
  /** "Public" | "Private" | "DomainAuthenticated" */
  category: string
}

export interface NetworkCheck {
  addresses: LanAddress[]
  profiles: NetworkProfile[]
  hostingPort: number | null
  announcing: boolean
}

// ── Payloads the host app publishes (opaque to Rust) ──

/** The shared schedule. `null` when the host has no schedule open. */
export interface SessionSnapshot {
  schedule: ServiceSchedule | null
  /**
   * Per collaborator (keyed by its {@link OpRequest.clientId}): the highest
   * edit `seq` the host has handled, whatever the outcome. A collaborator
   * drops its optimistic copies of acknowledged edits when the snapshot that
   * contains their effect arrives, so nothing is shown twice or flickers.
   */
  acks?: Record<string, number>
}

/** What's on screen on the host. */
export interface SessionLiveState {
  scheduleId: string | null
  itemId: string | null
  slideIndex: number | null
  /**
   * What the audience sees, so a collaborator's stage monitor (and its Live
   * panel) can show the host's output. Absent from older hosts.
   */
  output?: LiveOutputState
}

/** The host's audience output, as plain data (see `lib/collab/live`). */
export interface LiveOutputState {
  /** The output is on air (the host's Live switch). */
  onAir: boolean
  blackout: boolean
  /** Foreground cleared, backdrop showing. */
  clear: boolean
  verse: VerseRenderData | null
  versePages: VerseRenderData[] | null
  versePageIndex: number
  slide: Slide | null
  /** File paths are the host's own; a collaborator can't play them yet. */
  media: LiveMedia | null
  web: LiveWeb | null
}

// ── Going live together ──

/** What a collaborator asks to put on the host's output. */
export type LiveAction =
  /** An item of the shared schedule; `slideIndex` picks a deck's slide. */
  | {
      type: "item"
      scheduleId: string
      itemId: string
      slideIndex: number | null
    }
  /** A verse from the collaborator's own Bible panel (the important-verse case). */
  | { type: "verse"; verse: VerseRenderData }
  /** Blank (black) or clear the screen, or bring it back. */
  | { type: "visibility"; blackout?: boolean; clear?: boolean }
  /** An alert, with the collaborator's template (the host may not have it). */
  | { type: "alert"; template: AlertTemplate; message: string }

/** `ClientMsg::Live`. `ref` numbers this collaborator's requests from 1. */
export interface LiveRequest {
  clientId: string
  ref: number
  action: LiveAction
}

/** Why a go-live request didn't put anything on screen. */
export type LiveRefusal =
  /** The go-live rules (role, category) don't allow it. */
  | "not-allowed"
  /** The item isn't in the shared schedule (or can't go live, e.g. a header). */
  | "unavailable"
  | "declined"
  | "timed-out"
  /** A newer request from the same person replaced it. */
  | "superseded"
  /** A media item whose file hasn't finished copying to the host yet. */
  | "syncing"

/** What became of a go-live request (sent like {@link OpResult}). */
export type LiveResult =
  | { type: "liveApplied"; ref: number; urgent: boolean }
  | { type: "liveRequested"; ref: number; requestId: string }
  | { type: "liveApproved"; ref: number }
  | { type: "liveDenied"; ref: number; reason: LiveRefusal }

/** A go-live request in a few words: its category and what it shows. */
export interface LiveSummary {
  category: GoLiveCategory
  /** Item label, verse reference, alert text…; null for clear/blank. */
  label: string | null
  /** For visibility changes: what it turns on (`null` = back to normal). */
  visibility?: "blackout" | "clear" | null
}

/** A go-live request waiting for the host (or a co-host). */
export interface GoLiveRequest {
  requestId: string
  connId: string
  deviceId: string
  clientId: string
  ref: number
  name: string
  action: LiveAction
  summary: LiveSummary
  createdAt: number
  expiresAt: number
}

/** How a collaborator's go-live request ended, for the activity log. */
export type ActivityOutcome =
  | "applied"
  | "urgent"
  | "approved"
  | "declined"
  | "timed-out"
  | "superseded"
  | "refused"
  | "undone"

/** One line of the host's activity log (capped, newest last). */
export interface ActivityEntry {
  id: string
  at: number
  /** Who asked. */
  name: string
  deviceId: string | null
  summary: LiveSummary
  outcome: ActivityOutcome
  /** Who answered (approved / declined / undone): "host" or a co-host's name. */
  by?: string | null
}

// ── Shared editing ──

/**
 * A schedule edit sent by a collaborator. `clientId` is random per join (it
 * names this collaborator in presence and acks); `seq` counts its edits from
 * 1. The op addresses the host's schedule id; the host re-stamps `at` with
 * its own clock.
 */
export interface OpRequest {
  clientId: string
  seq: number
  op: ScheduleOp
  /**
   * The songs / presentations / themes a new or changed item needs, from the
   * collaborator's own library (the host adds the ones it doesn't have).
   */
  resources?: SessionResources
}

/** Why the host didn't apply a collaborator's edit. */
export type OpRejection =
  /** The rules don't let this device edit right now (role, host-only, locked while live). */
  | "not-allowed"
  /** Someone else has that item open in an editor. */
  | "locked"
  /** The edit isn't for the schedule the host is sharing. */
  | "not-shared"
  /** Malformed, or no longer makes sense (e.g. adds an item id that exists). */
  | "invalid"

/** What the host tells one collaborator about its edits (`HostMsg::OpResult`). */
export type OpResult =
  | {
      type: "rejected"
      seq: number
      reason: OpRejection
      /** Who holds the lock, for `locked`. */
      holderName?: string | null
    }
  /** Sent to the host (or a co-host) for approval; see `approved`/`declined`. */
  | { type: "requested"; seq: number; requestId: string }
  | { type: "approved"; requestId: string }
  | {
      type: "declined"
      requestId: string
      reason: "declined" | "timed-out" | OpRejection
    }

/**
 * A short, translatable description of an edit, for approval prompts:
 * the op type, the label of the item it touches (if any) and how many items.
 */
export interface EditSummary {
  action: ScheduleOpType
  itemLabel: string | null
  count: number
}

/** A collaborator's edit waiting for the host (or a co-host) to answer. */
export interface EditRequest {
  requestId: string
  connId: string
  deviceId: string
  clientId: string
  /** Display name of whoever asked. */
  name: string
  op: ScheduleOp
  /** Sent with the edit; added to the host's library if it's approved. */
  resources?: SessionResources
  summary: EditSummary
  createdAt: number
  expiresAt: number
}

/** What a collaborator tells the host about itself (`ClientMsg::Presence`). */
export interface PresenceUpdate {
  clientId: string
  /** The item selected in this collaborator's schedule, if any. */
  viewingItemId: string | null
  /** The item whose editor is open: a request for that item's edit lock. */
  editingItemId: string | null
  /** Co-hosts only: take the lock even if someone else holds it. */
  takeOver?: boolean
}

/** Someone in the session, as everyone sees them. */
export interface Participant {
  /** `"host"` for the host, otherwise the collaborator's `clientId`. */
  id: string
  name: string
  isHost: boolean
  viewingItemId: string | null
}

/** A soft lock: one person has this item's editor open. */
export interface ItemLock {
  itemId: string
  /** A {@link Participant.id}. */
  holderId: string
  holderName: string
  /** Unix ms when the lock was taken. */
  since: number
  /** Unix ms of the holder's last presence update (locks expire without them). */
  refreshedAt: number
}

/** The editing rules as they apply right now, so collaborators can grey out controls. */
export interface EditingRules {
  mode: EditingMode
  liveMode: LiveEditingMode
  serviceLive: boolean
}

/** `HostMsg::Presence`: who's here, edit locks, and the editing rules. */
export interface SessionPresence {
  /** The host's id of the shared schedule the item ids belong to. */
  scheduleId: string | null
  participants: Participant[]
  locks: ItemLock[]
  editing: EditingRules
  /** The host's media sync, by media asset id (absent: nothing syncing). */
  media?: Record<string, MediaSyncStatus>
}

/** `collab:peer-message`: an accepted peer's edit or presence, as relayed. */
export interface PeerMessageEvent {
  connId: string
  deviceId: string
  kind: "op" | "presence" | "live" | "upload" | "thumbs"
  payload: unknown
}

// ── Co-host administration ──

/** What a co-host asks the host to do. */
export type AdminAction =
  | { type: "approve"; connId: string }
  | { type: "decline"; connId: string }
  | { type: "setRole"; deviceId: string; role: CollabRole }
  | { type: "setBlocked"; deviceId: string; blocked: boolean }
  /** Remove (or allow) the device for the host's active service. */
  | { type: "setExcluded"; deviceId: string; excluded: boolean }
  /** Answer a collaborator's edit request. */
  | { type: "approveEdit"; requestId: string }
  | { type: "declineEdit"; requestId: string }
  /** Answer a collaborator's go-live request. */
  | { type: "approveLive"; requestId: string }
  | { type: "declineLive"; requestId: string }

/** `collab:peer-action`: an accepted peer's admin request, as relayed. */
export interface PeerActionEvent {
  connId: string
  deviceId: string
  action: unknown
}

export interface AdminDevice {
  deviceId: string
  name: string
  userName: string | null
  role: CollabRole
  blocked: boolean
  /** Removed for the host's active service. */
  excluded: boolean
  connected: boolean
  /** Whether the receiving co-host may change this device. */
  manageable: boolean
}

/** Sent by the host to each co-host. */
export interface AdminState {
  serviceName: string | null
  approvals: { connId: string; deviceName: string; userName: string | null }[]
  devices: AdminDevice[]
  /** Edits waiting for approval (the op itself stays on the host). */
  editRequests: Pick<
    EditRequest,
    "requestId" | "name" | "summary" | "expiresAt"
  >[]
  /** Go-live requests waiting for approval. */
  liveRequests: Pick<
    GoLiveRequest,
    "requestId" | "name" | "summary" | "expiresAt"
  >[]
}

// ── Media sync ──

/** Rust `transfer::FileEvent`. */
export type FileEvent =
  | { kind: "request"; transferId: string; key: unknown }
  | {
      kind: "offer"
      transferId: string
      hash: string
      size: number
      name: string
    }
  | { kind: "unavailable"; transferId: string; reason: string }
  | { kind: "progress"; transferId: string; received: number; size: number }
  | { kind: "done"; transferId: string; hash: string; path: string }
  | { kind: "failed"; transferId: string; reason: string }

/**
 * `collab:file`. `connId` is the collaborator (on the host), or null on a
 * collaborator, where the peer is always the host.
 */
export interface CollabFileEvent {
  connId: string | null
  event: FileEvent
}

export type MediaSyncState =
  /** Asked the other machine for the file. */
  | "waiting"
  | "syncing"
  | "ready"
  | "failed"
  /** Bigger than the host's media sync limit. */
  | "too-large"
  /** The other machine doesn't have (or won't share) the file. */
  | "unavailable"

export interface MediaSyncStatus {
  state: MediaSyncState
  received: number
  /** 0 until the size is known. */
  size: number
}

/** Library items the shared schedule's items refer to. */
export interface SessionResources {
  songs: Song[]
  presentations: Presentation[]
  /** Custom themes only; built-in themes are on every machine. */
  themes: Theme[]
}

// ── The host's shared folder ──

export type SharedMediaType = "image" | "video" | "audio"

/** One file in the host's shared folder, as collaborators see it. */
export interface CatalogFile {
  /** Relative to the folder, `/`-separated: the file's id. */
  rel: string
  name: string
  size: number
  mediaType: SharedMediaType
  modifiedMs: number
}

/** `HostMsg::Catalog`: what's in the host's shared folder (not the files). */
export interface SharedCatalog {
  /** The folder's own name, for display. */
  folderName: string
  files: CatalogFile[]
}

/** A shared-folder file on the host itself (Rust `SharedFile`). */
export interface SharedFolderFile extends CatalogFile {
  /** Absolute path on the host; never sent to collaborators. */
  path: string
}

/** `ClientMsg::Upload`: "may I send you this file for your shared folder?" */
export interface UploadRequest {
  clientId: string
  /** Random per request; the host pulls the file by it. */
  uploadId: string
  name: string
  size: number
  mediaType: SharedMediaType
}

/** Why the host didn't take a file. */
export type UploadRefusal =
  "declined" | "not-allowed" | "too-large" | "failed" | "disconnected"

/** What became of a file sent to the host (sent like {@link OpResult}). */
export type UploadResult =
  | { type: "uploadRequested"; uploadId: string }
  | { type: "uploadDone"; uploadId: string; rel: string }
  | { type: "uploadDeclined"; uploadId: string; reason: UploadRefusal }

/** `ClientMsg::Thumbs`: "send me previews of these shared-folder files". */
export interface ThumbsRequest {
  rels: string[]
}

/**
 * A shared-folder file's preview: a small JPEG data URL, or null when the host
 * has none for it (audio, or a file it couldn't decode). `modifiedMs` is the
 * host's copy's, so a preview of an older version is never shown.
 */
export interface SharedThumb {
  rel: string
  modifiedMs: number
  dataUrl: string | null
}

/** The host's answer to a {@link ThumbsRequest} (sent like {@link OpResult}). */
export interface ThumbsResult {
  type: "thumbs"
  thumbs: SharedThumb[]
}

/** Host: a file a collaborator offered, waiting for an answer. */
export interface PendingUpload {
  uploadId: string
  connId: string
  deviceId: string
  /** Who sent it. */
  fromName: string
  name: string
  size: number
  mediaType: SharedMediaType
  createdAt: number
}
