import { invoke } from "@tauri-apps/api/core"

import type {
  AdminAction,
  AdminState,
  ClientEvent,
  DiscoveredHost,
  HostStarted,
  JoinRequestEvent,
  JoinTarget,
  NetworkCheck,
  PeerActionEvent,
  PeerInfo,
  Resolution,
  SessionLiveState,
  SessionSnapshot,
} from "@/types/collab-session"

/**
 * Gateway for LAN collaboration: every `invoke`/`listen` for the collaboration
 * relay (`src-tauri/src/commands/collab.rs`) lives here, so the rest of the app
 * never sees command names or event strings.
 *
 * Host side: start/stop the relay, answer join requests, publish the shared
 * schedule and live state, kick/re-role peers. Collaborator side: discover
 * hosts, join, leave, and follow the `collab:client` event stream.
 */

const EVENTS = {
  joinRequest: "collab:join-request",
  peerLeft: "collab:peer-left",
  peerAction: "collab:peer-action",
  hosts: "collab:hosts",
  client: "collab:client",
} as const

// ── Host ──

export function startHosting(opts: {
  port: number
  sessionName: string
  joinCode: string
  discoverable: boolean
}): Promise<HostStarted> {
  return invoke<HostStarted>("collab_host_start", opts)
}

export function stopHosting(): Promise<void> {
  return invoke("collab_host_stop")
}

/** Apply settings changed while hosting; resolves with a discovery error, if any. */
export function updateHosting(opts: {
  joinCode: string
  sessionName: string
  discoverable: boolean
}): Promise<string | null> {
  return invoke<string | null>("collab_host_update", opts)
}

/** Answer a join request. Resolves false if that connection is already gone. */
export function resolveJoin(
  connId: string,
  resolution: Resolution
): Promise<boolean> {
  return invoke<boolean>("collab_host_resolve", { connId, resolution })
}

export function publishSnapshot(payload: SessionSnapshot): Promise<void> {
  return invoke("collab_host_publish_snapshot", { payload })
}

export function publishLive(payload: SessionLiveState): Promise<void> {
  return invoke("collab_host_publish_live", { payload })
}

/** Send co-host admin state to one peer; `null` clears it (demoted). */
export function sendAdminState(
  connId: string,
  payload: AdminState | null
): Promise<boolean> {
  return invoke<boolean>("collab_host_send_admin", { connId, payload })
}

export function kickPeer(connId: string, reason: string): Promise<boolean> {
  return invoke<boolean>("collab_host_kick", { connId, reason })
}

export function setPeerRole(connId: string, role: string): Promise<boolean> {
  return invoke<boolean>("collab_host_set_role", { connId, role })
}

export function listPeers(): Promise<PeerInfo[]> {
  return invoke<PeerInfo[]>("collab_host_peers")
}

/** Replace the host certificate (not while hosting); resolves with its fingerprint. */
export function regenerateIdentity(): Promise<string> {
  return invoke<string>("collab_regenerate_identity")
}

// ── Collaborator ──

export function startDiscovery(): Promise<void> {
  return invoke("collab_discover_start")
}

export function stopDiscovery(): Promise<void> {
  return invoke("collab_discover_stop")
}

/**
 * Start joining. Resolves once the attempt has started; the outcome arrives on
 * {@link onClientEvent}. Rejects only for a malformed target (e.g. a connect
 * code that doesn't decode) or when this machine is hosting.
 */
export function join(opts: {
  target: JoinTarget
  joinCode: string
  licenceToken: string
  userName: string | null
}): Promise<void> {
  return invoke("collab_join", opts)
}

/** As a co-host, ask the host to apply an admin action. */
export function sendAdminAction(action: AdminAction): Promise<void> {
  return invoke("collab_send_admin", { action })
}

export function leave(): Promise<void> {
  return invoke("collab_leave")
}

export function networkCheck(): Promise<NetworkCheck> {
  return invoke<NetworkCheck>("collab_network_check")
}

// ── Events ──

async function subscribe<T>(
  event: string,
  handler: (payload: T) => void
): Promise<() => void> {
  const { listen } = await import("@tauri-apps/api/event")
  return listen<T>(event, (e) => handler(e.payload))
}

export function onJoinRequest(
  handler: (req: JoinRequestEvent) => void
): Promise<() => void> {
  return subscribe(EVENTS.joinRequest, handler)
}

export function onPeerLeft(
  handler: (peer: { connId: string; deviceId: string }) => void
): Promise<() => void> {
  return subscribe(EVENTS.peerLeft, handler)
}

export function onPeerAction(
  handler: (event: PeerActionEvent) => void
): Promise<() => void> {
  return subscribe(EVENTS.peerAction, handler)
}

export function onDiscoveredHosts(
  handler: (hosts: DiscoveredHost[]) => void
): Promise<() => void> {
  return subscribe(EVENTS.hosts, handler)
}

export function onClientEvent(
  handler: (event: ClientEvent) => void
): Promise<() => void> {
  return subscribe(EVENTS.client, handler)
}

/**
 * Subscribe to several events at once; returns one disposer for all of them.
 * If any subscription fails, the ones already made are torn down before the
 * error propagates, so a caller never leaks listeners.
 */
export async function subscribeAll(
  subscriptions: (() => Promise<() => void>)[]
): Promise<() => void> {
  const disposers: (() => void)[] = []
  const dispose = () => disposers.forEach((fn) => fn())
  try {
    for (const sub of subscriptions) disposers.push(await sub())
  } catch (err) {
    dispose()
    throw err
  }
  return dispose
}
