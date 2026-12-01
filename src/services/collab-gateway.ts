import { invoke } from "@tauri-apps/api/core"

import type {
  AdminAction,
  AdminState,
  ClientEvent,
  CollabFileEvent,
  DiscoveredHost,
  HostStarted,
  JoinRequestEvent,
  JoinTarget,
  LiveRequest,
  LiveResult,
  NetworkCheck,
  OpRequest,
  OpResult,
  PeerActionEvent,
  PeerInfo,
  PeerMessageEvent,
  PresenceUpdate,
  Resolution,
  SessionLiveState,
  SessionPresence,
  SessionResources,
  SessionSnapshot,
  SharedCatalog,
  SharedFolderFile,
  ThumbsRequest,
  ThumbsResult,
  UploadRequest,
  UploadResult,
} from "@/types/collab-session"

/**
 * Gateway for LAN collaboration: every `invoke`/`listen` for the collaboration
 * relay (`src-tauri/src/commands/collab.rs`) lives here, so the rest of the app
 * never sees command names or event strings.
 *
 * Host side: start/stop the relay, answer join requests, publish the shared
 * schedule, live state and presence, answer collaborators' edits, kick/re-role
 * peers. Collaborator side: discover hosts, join, leave, send edits and
 * presence, and follow the `collab:client` event stream.
 */

const EVENTS = {
  joinRequest: "collab:join-request",
  peerLeft: "collab:peer-left",
  peerAction: "collab:peer-action",
  peerMessage: "collab:peer-message",
  hosts: "collab:hosts",
  client: "collab:client",
  file: "collab:file",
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

/** Who's here, edit locks and editing rules, to every collaborator. */
export function publishPresence(payload: SessionPresence): Promise<void> {
  return invoke("collab_host_publish_presence", { payload })
}

/**
 * Tell one peer what became of one of its edits or go-live requests.
 * Resolves false if it's gone.
 */
export function sendOpResult(
  connId: string,
  payload: OpResult | LiveResult | UploadResult | ThumbsResult
): Promise<boolean> {
  return invoke<boolean>("collab_host_send_op_result", { connId, payload })
}

/** The songs, presentations and themes the shared schedule needs. */
export function publishResources(payload: SessionResources): Promise<void> {
  return invoke("collab_host_publish_resources", { payload })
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

/** Send a schedule edit to the host. */
export function sendOp(payload: OpRequest): Promise<void> {
  return invoke("collab_send_op", { payload })
}

/** Tell the host what this collaborator is viewing and editing. */
export function sendPresence(payload: PresenceUpdate): Promise<void> {
  return invoke("collab_send_presence", { payload })
}

/** Ask the host to put something on its output. */
export function sendLive(payload: LiveRequest): Promise<void> {
  return invoke("collab_send_live", { payload })
}

export function leave(): Promise<void> {
  return invoke("collab_leave")
}

// ── Media sync (either side; `connId` null means "the host") ──

/** Ask a peer for the file it knows as `key`. Resolves false if it's gone. */
export function requestFile(
  connId: string | null,
  transferId: string,
  key: unknown
): Promise<boolean> {
  return invoke<boolean>("collab_file_request", { connId, transferId, key })
}

/** Serve a file of ours the peer asked for (hashes it first). */
export function serveFile(
  connId: string | null,
  transferId: string,
  path: string
): Promise<boolean> {
  return invoke<boolean>("collab_file_serve", { connId, transferId, path })
}

export function denyFile(
  connId: string | null,
  transferId: string,
  reason: string
): Promise<boolean> {
  return invoke<boolean>("collab_file_deny", { connId, transferId, reason })
}

/**
 * Accept a peer's offer and start pulling. Resolves with the local path at
 * once when the file is already here (same hash), else null.
 */
export function acceptFile(
  connId: string | null,
  transferId: string,
  hash: string,
  size: number,
  ext: string
): Promise<string | null> {
  return invoke<string | null>("collab_file_accept", {
    connId,
    transferId,
    hash,
    size,
    ext,
  })
}

/** Which of these local files exist on this machine. */
export function pathsExist(paths: string[]): Promise<boolean[]> {
  return invoke<boolean[]>("collab_paths_exist", { paths })
}

/** Stop a transfer; its partial file is kept to resume later. */
export function cancelFile(transferId: string): Promise<void> {
  return invoke("collab_file_cancel", { transferId })
}

// ── The host's shared folder ──

/** The media files in a folder (a few levels deep, capped). */
export function listSharedFolder(path: string): Promise<SharedFolderFile[]> {
  return invoke<SharedFolderFile[]>("collab_list_shared_folder", { path })
}

/** What's in the host's shared folder, to every collaborator. */
export function publishCatalog(payload: SharedCatalog): Promise<void> {
  return invoke("collab_host_publish_catalog", { payload })
}

/** Copy a received file into the shared folder; resolves with its new path. */
export function saveToSharedFolder(
  src: string,
  folder: string,
  name: string
): Promise<string> {
  return invoke<string>("collab_save_to_shared_folder", { src, folder, name })
}

/** A local file's size, or null when it isn't a readable file. */
export function fileSize(path: string): Promise<number | null> {
  return invoke<number | null>("collab_file_size", { path })
}

/** Ask the host to take a file into its shared folder. */
export function sendUpload(payload: UploadRequest): Promise<void> {
  return invoke("collab_send_upload", { payload })
}

/** Ask the host for previews of files in its shared folder. */
export function sendThumbs(payload: ThumbsRequest): Promise<void> {
  return invoke("collab_send_thumbs", { payload })
}

/** A small JPEG preview of an image file, as a data URL. */
export function imageThumbnail(path: string, maxSize: number): Promise<string> {
  return invoke<string>("collab_image_thumbnail", { path, maxSize })
}

/** Pick the folder to share; null when cancelled. */
export async function pickSharedFolder(): Promise<string | null> {
  const { open } = await import("@tauri-apps/plugin-dialog")
  const picked = await open({ directory: true, multiple: false })
  return typeof picked === "string" ? picked : null
}

/** Pick a media file to send to the host; null when cancelled. */
export async function pickFileToSend(): Promise<string | null> {
  const { open } = await import("@tauri-apps/plugin-dialog")
  const picked = await open({
    multiple: false,
    filters: [
      {
        name: "Media",
        extensions: [
          "png",
          "jpg",
          "jpeg",
          "webp",
          "gif",
          "bmp",
          "svg",
          "mp4",
          "webm",
          "mov",
          "avi",
          "mkv",
          "mp3",
          "wav",
          "ogg",
          "flac",
          "aac",
          "m4a",
          "wma",
        ],
      },
    ],
  })
  return typeof picked === "string" ? picked : null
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

/** A collaborator's edit or presence update (host side). */
export function onPeerMessage(
  handler: (event: PeerMessageEvent) => void
): Promise<() => void> {
  return subscribe(EVENTS.peerMessage, handler)
}

export function onDiscoveredHosts(
  handler: (hosts: DiscoveredHost[]) => void
): Promise<() => void> {
  return subscribe(EVENTS.hosts, handler)
}

export function onFileEvent(
  handler: (event: CollabFileEvent) => void
): Promise<() => void> {
  return subscribe(EVENTS.file, handler)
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
