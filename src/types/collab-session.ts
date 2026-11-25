import type { CollabRole } from "./collab"
import type { ServiceSchedule } from "./schedule"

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
  | { type: "connected"; fingerprint: string }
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
}

/** What's on screen on the host. */
export interface SessionLiveState {
  scheduleId: string | null
  itemId: string | null
  slideIndex: number | null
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
}
