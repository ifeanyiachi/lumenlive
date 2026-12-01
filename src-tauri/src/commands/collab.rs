//! Collaboration commands: the Tauri edge of `lumenlive-collab`.
//!
//! The host app's frontend owns the schedule and the policy; these commands
//! start/stop the secure relay, carry the frontend's decisions to it, and turn
//! relay callbacks into events. Every command name and event string here is
//! mirrored in `src/services/collab-gateway.ts` and nowhere else.
//!
//! Events:
//! - `collab:join-request` — a joiner passed the code + licence gate
//! - `collab:peer-left` — a connection ended
//! - `collab:peer-action` — an accepted peer asked to manage the session
//!   (the host app checks it is a co-host and the action is allowed)
//! - `collab:peer-message` — an accepted peer sent a schedule edit (`op`), a
//!   presence update (`presence`) or a go-live request (`live`); the host app
//!   validates and decides
//! - `collab:hosts` — the discovered-host list changed
//! - `collab:client` — this machine's connection to a host: `connected`,
//!   `message`, or `disconnected`, in order
//! - `collab:file` — media sync: a file request, offer, progress, done or
//!   failure, with the peer's `connId` (null on a collaborator: the host)

use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use lumenlive_collab::client::{self, ClientEvents, ClientHandle, Disconnect, JoinParams};
use lumenlive_collab::code;
use lumenlive_collab::discovery::{self, Advertisement, Browser, DiscoveredHost};
use lumenlive_collab::net::{self, LanAddress};
use lumenlive_collab::protocol::{HostMsg, RefusalReason};
use lumenlive_collab::server::{
    self, HostConfig, HostEvents, HostHandle, JoinDecision, JoinRequest, LicenceInfo, PeerInfo,
    PeerMessageKind,
};
use lumenlive_collab::tls::{HostIdentity, Pin};
use lumenlive_collab::transfer::{Accepted, FileEvent, FileMsg, Transfers};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::Mutex;

const EVENT_JOIN_REQUEST: &str = "collab:join-request";
const EVENT_PEER_LEFT: &str = "collab:peer-left";
const EVENT_PEER_ACTION: &str = "collab:peer-action";
const EVENT_PEER_MESSAGE: &str = "collab:peer-message";
const EVENT_HOSTS: &str = "collab:hosts";
const EVENT_CLIENT: &str = "collab:client";
const EVENT_FILE: &str = "collab:file";
const HOST_ID_FILE: &str = "collab-host-id";

struct HostRuntime {
    handle: HostHandle,
    advert: Option<Advertisement>,
    host_id: String,
    fingerprint_hex: String,
    session_name: String,
}

/// Managed state. A tokio mutex because starting a host awaits the bind.
#[derive(Default)]
pub struct CollabRuntime {
    host: Option<HostRuntime>,
    client: Option<ClientHandle>,
    browser: Option<Browser>,
    /// Media sync, for hosting and joining alike (created on first use).
    transfers: Option<Arc<Transfers>>,
}

/// The media-sync store: received files live in `collab/media`, named by hash.
fn transfers(app: &AppHandle, rt: &mut CollabRuntime) -> Result<Arc<Transfers>, String> {
    if let Some(t) = &rt.transfers {
        return Ok(t.clone());
    }
    let t = Arc::new(Transfers::new(collab_dir(app)?.join("media")));
    rt.transfers = Some(t.clone());
    Ok(t)
}

fn emit_file(app: &AppHandle, conn_id: Option<&str>, event: &FileEvent) {
    let _ = app.emit(
        EVENT_FILE,
        serde_json::json!({ "connId": conn_id, "event": event }),
    );
}

pub type CollabState = Mutex<CollabRuntime>;

fn collab_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("collab"))
}

/// A stable id for this machine as a host, so joiners can recognise it across
/// restarts and address changes.
fn host_id(dir: &std::path::Path) -> Result<String, String> {
    let path = dir.join(HOST_ID_FILE);
    if let Ok(id) = std::fs::read_to_string(&path) {
        let id = id.trim().to_string();
        if !id.is_empty() {
            return Ok(id);
        }
    }
    let id = uuid::Uuid::new_v4().to_string();
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    std::fs::write(&path, &id).map_err(|e| e.to_string())?;
    Ok(id)
}

fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_secs()).unwrap_or(i64::MAX))
}

fn host_name() -> String {
    sysinfo::System::host_name().unwrap_or_else(|| "LumenLive".to_string())
}

/// The real offline licence check, for joiners. Tokens don't carry a team
/// claim yet, so every licence reads as individual (`team_org_id: None`).
fn verify_joiner_licence(token: &str, device_id: &str) -> LicenceInfo {
    let result = lumenlive_licensing::verify_license(token, device_id, now_unix());
    let (tier, features) = result
        .claims
        .map(|c| (Some(c.tier), c.features))
        .unwrap_or_default();
    LicenceInfo {
        valid: result.valid,
        reason: result.reason,
        tier,
        features,
        team_org_id: None,
    }
}

struct HostEmitter(AppHandle);

impl HostEvents for HostEmitter {
    fn file_event(&self, conn_id: &str, event: FileEvent) {
        emit_file(&self.0, Some(conn_id), &event);
    }

    fn join_request(&self, req: JoinRequest) {
        let _ = self.0.emit(EVENT_JOIN_REQUEST, req);
    }

    fn peer_left(&self, conn_id: &str, device_id: &str) {
        let _ = self.0.emit(
            EVENT_PEER_LEFT,
            serde_json::json!({ "connId": conn_id, "deviceId": device_id }),
        );
    }

    fn peer_action(&self, conn_id: &str, device_id: &str, action: Value) {
        let _ = self.0.emit(
            EVENT_PEER_ACTION,
            serde_json::json!({ "connId": conn_id, "deviceId": device_id, "action": action }),
        );
    }

    fn peer_message(&self, conn_id: &str, device_id: &str, kind: PeerMessageKind, payload: Value) {
        let _ = self.0.emit(
            EVENT_PEER_MESSAGE,
            serde_json::json!({
                "connId": conn_id,
                "deviceId": device_id,
                "kind": kind,
                "payload": payload,
            }),
        );
    }
}

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum ClientEvent {
    Connected {
        fingerprint: String,
        ip: String,
        port: u16,
    },
    Message {
        message: HostMsg,
    },
    Disconnected {
        reason: Disconnect,
    },
}

struct ClientEmitter(AppHandle);

impl ClientEvents for ClientEmitter {
    fn file_event(&self, event: FileEvent) {
        emit_file(&self.0, None, &event);
    }

    fn connected(&self, fingerprint_hex: String, addr: SocketAddr) {
        let _ = self.0.emit(
            EVENT_CLIENT,
            ClientEvent::Connected {
                fingerprint: fingerprint_hex,
                ip: addr.ip().to_string(),
                port: addr.port(),
            },
        );
    }

    fn message(&self, message: HostMsg) {
        let _ = self.0.emit(EVENT_CLIENT, ClientEvent::Message { message });
    }

    fn disconnected(&self, reason: Disconnect) {
        let _ = self
            .0
            .emit(EVENT_CLIENT, ClientEvent::Disconnected { reason });
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectCode {
    #[serde(flatten)]
    address: LanAddress,
    code: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostStarted {
    port: u16,
    host_id: String,
    fingerprint: String,
    /// One connect code per usable address, best first.
    connect_codes: Vec<ConnectCode>,
    /// `None` when announcing was requested and worked, else why not.
    discovery_error: Option<String>,
    discoverable: bool,
}

fn connect_codes(port: u16, fingerprint: &[u8; 32]) -> Vec<ConnectCode> {
    net::lan_addresses()
        .into_iter()
        .map(|address| ConnectCode {
            code: code::encode(SocketAddrV4::new(address.ip, port), fingerprint),
            address,
        })
        .collect()
}

fn started(
    rt: &HostRuntime,
    identity_fp: &[u8; 32],
    discovery_error: Option<String>,
) -> HostStarted {
    HostStarted {
        port: rt.handle.bound_port,
        host_id: rt.host_id.clone(),
        fingerprint: rt.fingerprint_hex.clone(),
        connect_codes: connect_codes(rt.handle.bound_port, identity_fp),
        discoverable: rt.advert.is_some(),
        discovery_error,
    }
}

fn announce(rt: &HostRuntime) -> Result<Advertisement, String> {
    discovery::advertise(
        &rt.host_id,
        &rt.session_name,
        rt.handle.bound_port,
        &rt.fingerprint_hex,
    )
    .map_err(|e| e.to_string())
}

/// Start hosting. Tries `port`; if it's taken, falls back to any free port (the
/// connect codes and the announcement carry whichever port was bound).
#[tauri::command]
pub async fn collab_host_start(
    app: AppHandle,
    state: State<'_, CollabState>,
    port: u16,
    session_name: String,
    join_code: String,
    discoverable: bool,
) -> Result<HostStarted, String> {
    let mut rt = state.lock().await;
    if rt.host.is_some() {
        return Err("Already hosting".into());
    }
    if rt.client.is_some() {
        return Err("Leave the session you joined before hosting".into());
    }
    let dir = collab_dir(&app)?;
    let identity = HostIdentity::load_or_create(&dir).map_err(|e| e.to_string())?;
    let fingerprint = identity.fingerprint();
    let host_id = host_id(&dir)?;
    let events: Arc<dyn HostEvents> = Arc::new(HostEmitter(app.clone()));
    let media = transfers(&app, &mut rt)?;
    let config = |port| HostConfig {
        port,
        host_id: host_id.clone(),
        session_name: session_name.clone(),
        join_code: join_code.clone(),
        identity: identity.clone(),
        verify_licence: Arc::new(verify_joiner_licence),
        max_peers: server::DEFAULT_MAX_PEERS,
        transfers: media.clone(),
    };
    let handle = match server::start_host(config(port), events.clone()).await {
        Ok(handle) => handle,
        Err(e) if port != 0 => {
            log::warn!("[collab] port {port} unavailable ({e}); using a free port");
            server::start_host(config(0), events)
                .await
                .map_err(|e| e.to_string())?
        }
        Err(e) => return Err(e.to_string()),
    };

    let mut host = HostRuntime {
        handle,
        advert: None,
        host_id,
        fingerprint_hex: identity.fingerprint_hex(),
        session_name,
    };
    let mut discovery_error = None;
    if discoverable {
        match announce(&host) {
            Ok(advert) => host.advert = Some(advert),
            Err(e) => discovery_error = Some(e),
        }
    }
    let info = started(&host, &fingerprint, discovery_error);
    rt.host = Some(host);
    Ok(info)
}

#[tauri::command]
pub async fn collab_host_stop(state: State<'_, CollabState>) -> Result<(), String> {
    let mut rt = state.lock().await;
    if let Some(host) = rt.host.take() {
        host.handle.stop();
    }
    Ok(())
}

/// The host app's answer to a join request.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Resolution {
    Accept { role: String },
    Pending,
    Refuse { reason: String },
}

#[tauri::command]
pub async fn collab_host_resolve(
    state: State<'_, CollabState>,
    conn_id: String,
    resolution: Resolution,
) -> Result<bool, String> {
    let rt = state.lock().await;
    let host = rt.host.as_ref().ok_or("Not hosting")?;
    let decision = match resolution {
        Resolution::Accept { role } => JoinDecision::Accept { role },
        Resolution::Pending => JoinDecision::Pending,
        Resolution::Refuse { reason } => {
            JoinDecision::Refuse(RefusalReason::from_str_lossy(&reason))
        }
    };
    Ok(host.handle.resolve(&conn_id, decision))
}

#[tauri::command]
pub async fn collab_host_publish_snapshot(
    state: State<'_, CollabState>,
    payload: Value,
) -> Result<(), String> {
    if let Some(host) = state.lock().await.host.as_ref() {
        host.handle.publish_snapshot(payload);
    }
    Ok(())
}

#[tauri::command]
pub async fn collab_host_publish_live(
    state: State<'_, CollabState>,
    payload: Value,
) -> Result<(), String> {
    if let Some(host) = state.lock().await.host.as_ref() {
        host.handle.publish_live(payload);
    }
    Ok(())
}

#[tauri::command]
pub async fn collab_host_publish_presence(
    state: State<'_, CollabState>,
    payload: Value,
) -> Result<(), String> {
    if let Some(host) = state.lock().await.host.as_ref() {
        host.handle.publish_presence(payload);
    }
    Ok(())
}

/// Tell one peer what became of one of its edits.
#[tauri::command]
pub async fn collab_host_send_op_result(
    state: State<'_, CollabState>,
    conn_id: String,
    payload: Value,
) -> Result<bool, String> {
    let rt = state.lock().await;
    Ok(rt
        .host
        .as_ref()
        .is_some_and(|h| h.handle.send_op_result(&conn_id, payload)))
}

/// Send co-host admin state (approvals, devices) to one co-host peer.
#[tauri::command]
pub async fn collab_host_send_admin(
    state: State<'_, CollabState>,
    conn_id: String,
    payload: Value,
) -> Result<bool, String> {
    let rt = state.lock().await;
    Ok(rt
        .host
        .as_ref()
        .is_some_and(|h| h.handle.send_admin(&conn_id, payload)))
}

#[tauri::command]
pub async fn collab_host_kick(
    state: State<'_, CollabState>,
    conn_id: String,
    reason: String,
) -> Result<bool, String> {
    let rt = state.lock().await;
    Ok(rt
        .host
        .as_ref()
        .is_some_and(|h| h.handle.kick(&conn_id, &reason)))
}

#[tauri::command]
pub async fn collab_host_set_role(
    state: State<'_, CollabState>,
    conn_id: String,
    role: String,
) -> Result<bool, String> {
    let rt = state.lock().await;
    Ok(rt
        .host
        .as_ref()
        .is_some_and(|h| h.handle.set_role(&conn_id, &role)))
}

/// Apply settings changed while hosting. A new session name re-announces;
/// toggling `discoverable` starts or withdraws the announcement.
#[tauri::command]
pub async fn collab_host_update(
    state: State<'_, CollabState>,
    join_code: String,
    session_name: String,
    discoverable: bool,
) -> Result<Option<String>, String> {
    let mut rt = state.lock().await;
    let Some(host) = rt.host.as_mut() else {
        return Ok(None);
    };
    host.handle.set_join_code(&join_code);
    let renamed = host.session_name != session_name;
    if renamed {
        host.handle.set_session_name(&session_name);
        host.session_name = session_name;
    }
    let mut discovery_error = None;
    if !discoverable {
        host.advert = None;
    } else if host.advert.is_none() || renamed {
        // Drop the old record before announcing the new one.
        host.advert = None;
        match announce(host) {
            Ok(advert) => host.advert = Some(advert),
            Err(e) => discovery_error = Some(e),
        }
    }
    Ok(discovery_error)
}

#[tauri::command]
pub async fn collab_host_peers(state: State<'_, CollabState>) -> Result<Vec<PeerInfo>, String> {
    Ok(state
        .lock()
        .await
        .host
        .as_ref()
        .map(|h| h.handle.peers())
        .unwrap_or_default())
}

/// Replace the host certificate. Every collaborator must re-pin (new connect
/// code), so this is refused while hosting.
#[tauri::command]
pub async fn collab_regenerate_identity(
    app: AppHandle,
    state: State<'_, CollabState>,
) -> Result<String, String> {
    if state.lock().await.host.is_some() {
        return Err("Stop hosting before replacing the certificate".into());
    }
    let identity = HostIdentity::regenerate(&collab_dir(&app)?).map_err(|e| e.to_string())?;
    Ok(identity.fingerprint_hex())
}

#[tauri::command]
pub async fn collab_discover_start(
    app: AppHandle,
    state: State<'_, CollabState>,
) -> Result<(), String> {
    let mut rt = state.lock().await;
    if rt.browser.is_some() {
        return Ok(());
    }
    let browser = discovery::browse(move |hosts: Vec<DiscoveredHost>| {
        let _ = app.emit(EVENT_HOSTS, hosts);
    })
    .map_err(|e| e.to_string())?;
    rt.browser = Some(browser);
    Ok(())
}

#[tauri::command]
pub async fn collab_discover_stop(state: State<'_, CollabState>) -> Result<(), String> {
    // Dropping the browser stops it (joins its thread), so do it off the lock
    // holder's async context.
    let browser = state.lock().await.browser.take();
    if let Some(browser) = browser {
        tauri::async_runtime::spawn_blocking(move || drop(browser))
            .await
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Where to connect: a typed connect code, or a host from discovery.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum JoinTarget {
    Code {
        code: String,
    },
    Discovered {
        ip: Ipv4Addr,
        port: u16,
        fingerprint: String,
    },
}

#[tauri::command]
pub async fn collab_join(
    app: AppHandle,
    state: State<'_, CollabState>,
    target: JoinTarget,
    join_code: String,
    licence_token: String,
    user_name: Option<String>,
) -> Result<(), String> {
    let mut rt = state.lock().await;
    if rt.host.is_some() {
        return Err("Stop hosting before joining another session".into());
    }
    let (addr, pin) = match target {
        JoinTarget::Code { code } => {
            let target = code::decode(&code).map_err(|e| e.to_string())?;
            (SocketAddr::V4(target.addr), target.pin)
        }
        JoinTarget::Discovered {
            ip,
            port,
            fingerprint,
        } => (
            SocketAddr::V4(SocketAddrV4::new(ip, port)),
            Pin::from_hex(&fingerprint).map_err(|e| e.to_string())?,
        ),
    };
    if let Some(old) = rt.client.take() {
        old.leave();
    }
    let device_id = machine_uid::get().map_err(|e| e.to_string())?;
    let media = transfers(&app, &mut rt)?;
    rt.client = Some(client::connect(
        addr,
        pin,
        JoinParams {
            device_id,
            device_name: host_name(),
            user_name,
            licence_token,
            join_code,
        },
        Arc::new(ClientEmitter(app)),
        media,
    ));
    Ok(())
}

/// As a co-host, ask the host to apply an admin action.
#[tauri::command]
pub async fn collab_send_admin(state: State<'_, CollabState>, action: Value) -> Result<(), String> {
    let rt = state.lock().await;
    let client = rt.client.as_ref().ok_or("Not in a session")?;
    client.send_admin(action);
    Ok(())
}

/// Send a schedule edit to the host.
#[tauri::command]
pub async fn collab_send_op(state: State<'_, CollabState>, payload: Value) -> Result<(), String> {
    let rt = state.lock().await;
    let client = rt.client.as_ref().ok_or("Not in a session")?;
    client.send_op(payload);
    Ok(())
}

/// Tell the host what this collaborator is viewing and editing.
#[tauri::command]
pub async fn collab_send_presence(
    state: State<'_, CollabState>,
    payload: Value,
) -> Result<(), String> {
    let rt = state.lock().await;
    let client = rt.client.as_ref().ok_or("Not in a session")?;
    client.send_presence(payload);
    Ok(())
}

/// Ask the host to put something on its output.
#[tauri::command]
pub async fn collab_send_live(state: State<'_, CollabState>, payload: Value) -> Result<(), String> {
    let rt = state.lock().await;
    let client = rt.client.as_ref().ok_or("Not in a session")?;
    client.send_live(payload);
    Ok(())
}

/// Send a file-transfer message to a collaborator (`conn_id`), or to the host
/// when `conn_id` is null. False when there's no such peer.
fn send_file(rt: &CollabRuntime, conn_id: Option<&str>, msg: FileMsg) -> bool {
    match conn_id {
        Some(conn_id) => rt
            .host
            .as_ref()
            .is_some_and(|h| h.handle.send_file(conn_id, msg)),
        None => rt.client.as_ref().is_some_and(|c| {
            c.send_file(msg);
            true
        }),
    }
}

/// Media sync: ask a peer for the file it knows as `key`.
#[tauri::command]
pub async fn collab_file_request(
    state: State<'_, CollabState>,
    conn_id: Option<String>,
    transfer_id: String,
    key: Value,
) -> Result<bool, String> {
    let rt = state.lock().await;
    Ok(send_file(
        &rt,
        conn_id.as_deref(),
        FileMsg::Request { transfer_id, key },
    ))
}

/// Media sync: serve a local file the peer asked for. The app picked `path`
/// from its own library; it never comes from the peer. Hashing runs off the
/// runtime, without holding the collaboration lock.
#[tauri::command]
pub async fn collab_file_serve(
    app: AppHandle,
    state: State<'_, CollabState>,
    conn_id: Option<String>,
    transfer_id: String,
    path: String,
) -> Result<bool, String> {
    let media = transfers(&app, &mut *state.lock().await)?;
    let tid = transfer_id.clone();
    let msg = tauri::async_runtime::spawn_blocking(move || {
        media
            .serve(&tid, std::path::Path::new(&path))
            .unwrap_or(FileMsg::Unavailable {
                transfer_id: tid,
                reason: "read-failed".into(),
            })
    })
    .await
    .map_err(|e| e.to_string())?;
    let rt = state.lock().await;
    Ok(send_file(&rt, conn_id.as_deref(), msg))
}

/// Media sync: refuse a request (unknown file, not shared…).
#[tauri::command]
pub async fn collab_file_deny(
    state: State<'_, CollabState>,
    conn_id: Option<String>,
    transfer_id: String,
    reason: String,
) -> Result<bool, String> {
    let rt = state.lock().await;
    Ok(send_file(
        &rt,
        conn_id.as_deref(),
        FileMsg::Unavailable {
            transfer_id,
            reason,
        },
    ))
}

/// Media sync: accept an offer and start (or resume) pulling. Resolves with
/// the local path straight away when the file is already here.
#[tauri::command]
pub async fn collab_file_accept(
    app: AppHandle,
    state: State<'_, CollabState>,
    conn_id: Option<String>,
    transfer_id: String,
    hash: String,
    size: u64,
    ext: String,
) -> Result<Option<String>, String> {
    let media = transfers(&app, &mut *state.lock().await)?;
    let accepted =
        tauri::async_runtime::spawn_blocking(move || media.accept(&transfer_id, &hash, size, &ext))
            .await
            .map_err(|e| e.to_string())??;
    match accepted {
        Accepted::AlreadyHave(path) => Ok(Some(path.to_string_lossy().into_owned())),
        Accepted::Pull(pull) => {
            let rt = state.lock().await;
            if send_file(&rt, conn_id.as_deref(), pull) {
                Ok(None)
            } else {
                Err("The peer is no longer connected".into())
            }
        }
    }
}

/// Media sync: stop a transfer (its partial file stays, to resume later).
#[tauri::command]
pub async fn collab_file_cancel(
    app: AppHandle,
    state: State<'_, CollabState>,
    transfer_id: String,
) -> Result<(), String> {
    transfers(&app, &mut *state.lock().await)?.cancel(&transfer_id);
    Ok(())
}

/// Media sync: which of these local files exist (a media item or slide may
/// already resolve on this machine, e.g. a shared network drive).
#[tauri::command]
pub async fn collab_paths_exist(paths: Vec<String>) -> Vec<bool> {
    tauri::async_runtime::spawn_blocking(move || {
        paths
            .iter()
            .map(|p| std::path::Path::new(p).is_file())
            .collect()
    })
    .await
    .unwrap_or_default()
}

/// One media file in the host's shared folder.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedFile {
    /// Relative to the folder, `/`-separated: the file's id in the catalog.
    rel: String,
    /// Absolute path on this machine (never sent to collaborators).
    path: String,
    name: String,
    size: u64,
    media_type: &'static str,
    modified_ms: u64,
}

/// How deep and how many: a shared folder is for a service's media, not a
/// whole drive.
const SHARED_MAX_DEPTH: usize = 3;
const SHARED_MAX_FILES: usize = 2000;

fn list_shared(root: &std::path::Path) -> Vec<SharedFile> {
    let mut out = Vec::new();
    let mut stack = vec![(root.to_path_buf(), 0usize)];
    while let Some((dir, depth)) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            if out.len() >= SHARED_MAX_FILES {
                return out;
            }
            let path = entry.path();
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') {
                continue;
            }
            if meta.is_dir() {
                if depth + 1 < SHARED_MAX_DEPTH {
                    stack.push((path, depth + 1));
                }
                continue;
            }
            let Some(media_type) = super::media::classify_media(&path) else {
                continue;
            };
            let Ok(rel) = path.strip_prefix(root) else {
                continue;
            };
            let rel = rel
                .components()
                .map(|c| c.as_os_str().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("/");
            let modified_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX));
            out.push(SharedFile {
                rel,
                path: path.to_string_lossy().into_owned(),
                name,
                size: meta.len(),
                media_type,
                modified_ms,
            });
        }
    }
    out
}

/// The media files in a shared folder (a few levels deep, capped).
#[tauri::command]
pub async fn collab_list_shared_folder(path: String) -> Result<Vec<SharedFile>, String> {
    tauri::async_runtime::spawn_blocking(move || list_shared(std::path::Path::new(&path)))
        .await
        .map_err(|e| e.to_string())
}

/// A file's size, or null when it isn't a readable file.
#[tauri::command]
pub async fn collab_file_size(path: String) -> Option<u64> {
    std::fs::metadata(path)
        .ok()
        .filter(std::fs::Metadata::is_file)
        .map(|m| m.len())
}

/// A file name safe to create in a folder: no separators or reserved
/// characters, no leading dots, bounded length.
fn safe_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_control() || r#"<>:"/\|?*"#.contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let cleaned = cleaned.trim().trim_start_matches('.').trim();
    let cleaned: String = cleaned.chars().take(150).collect();
    if cleaned.is_empty() {
        "file".into()
    } else {
        cleaned
    }
}

/// Copy a received file into the shared folder under `name` (made safe and
/// unique: "intro (2).mp4"). Resolves with the new path.
#[tauri::command]
pub async fn collab_save_to_shared_folder(
    src: String,
    folder: String,
    name: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = std::path::Path::new(&folder);
        std::fs::create_dir_all(folder).map_err(|e| e.to_string())?;
        let name = safe_file_name(&name);
        let (stem, ext) = match name.rsplit_once('.') {
            Some((s, e)) if !s.is_empty() => (s.to_string(), format!(".{e}")),
            _ => (name.clone(), String::new()),
        };
        let mut target = folder.join(&name);
        let mut n = 2;
        while target.exists() {
            target = folder.join(format!("{stem} ({n}){ext}"));
            n += 1;
        }
        std::fs::copy(&src, &target).map_err(|e| e.to_string())?;
        Ok(target.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// What's in the host's shared folder, to every collaborator.
#[tauri::command]
pub async fn collab_host_publish_catalog(
    state: State<'_, CollabState>,
    payload: Value,
) -> Result<(), String> {
    if let Some(host) = state.lock().await.host.as_ref() {
        host.handle.publish_catalog(payload);
    }
    Ok(())
}

/// Ask the host to accept a file into its shared folder.
#[tauri::command]
pub async fn collab_send_upload(
    state: State<'_, CollabState>,
    payload: Value,
) -> Result<(), String> {
    let rt = state.lock().await;
    let client = rt.client.as_ref().ok_or("Not in a session")?;
    client.send_upload(payload);
    Ok(())
}

/// Ask the host for previews of files in its shared folder.
#[tauri::command]
pub async fn collab_send_thumbs(
    state: State<'_, CollabState>,
    payload: Value,
) -> Result<(), String> {
    let rt = state.lock().await;
    let client = rt.client.as_ref().ok_or("Not in a session")?;
    client.send_thumbs(payload);
    Ok(())
}

/// A small JPEG preview of an image, as a data URL: what the host sends
/// collaborators for its shared folder (JPEG keeps it to a few KB; PNG
/// photos run far larger). Decoding runs off the async runtime.
#[tauri::command]
pub async fn collab_image_thumbnail(path: String, max_size: u32) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let img = image::open(&path).map_err(|e| e.to_string())?;
        let thumb = img.thumbnail(max_size, max_size).to_rgb8();
        let mut buf = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 70)
            .encode_image(&thumb)
            .map_err(|e| e.to_string())?;
        Ok(format!(
            "data:image/jpeg;base64,{}",
            base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &buf)
        ))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The songs, presentations and themes the shared schedule needs.
#[tauri::command]
pub async fn collab_host_publish_resources(
    state: State<'_, CollabState>,
    payload: Value,
) -> Result<(), String> {
    if let Some(host) = state.lock().await.host.as_ref() {
        host.handle.publish_resources(payload);
    }
    Ok(())
}

#[tauri::command]
pub async fn collab_leave(state: State<'_, CollabState>) -> Result<(), String> {
    if let Some(client) = state.lock().await.client.take() {
        client.leave();
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkProfile {
    name: String,
    interface_alias: String,
    /// `Public` | `Private` | `DomainAuthenticated`
    category: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkCheck {
    addresses: Vec<LanAddress>,
    /// Windows network profiles; empty elsewhere or if they couldn't be read.
    profiles: Vec<NetworkProfile>,
    hosting_port: Option<u16>,
    announcing: bool,
}

#[cfg(windows)]
fn network_profiles() -> Vec<NetworkProfile> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    // ToString() so the category is a name rather than an enum number on
    // Windows PowerShell 5.1.
    let script = "Get-NetConnectionProfile | Select-Object Name,InterfaceAlias,\
                  @{n='NetworkCategory';e={$_.NetworkCategory.ToString()}} \
                  | ConvertTo-Json -Compress";
    let Ok(output) = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    else {
        return Vec::new();
    };
    parse_profiles(&String::from_utf8_lossy(&output.stdout))
}

#[cfg(not(windows))]
fn network_profiles() -> Vec<NetworkProfile> {
    Vec::new()
}

/// `ConvertTo-Json` emits one object for a single profile and an array for
/// several.
#[cfg_attr(not(windows), allow(dead_code))]
fn parse_profiles(json: &str) -> Vec<NetworkProfile> {
    let Ok(value) = serde_json::from_str::<Value>(json.trim()) else {
        return Vec::new();
    };
    let items = match value {
        Value::Array(items) => items,
        other => vec![other],
    };
    let field = |v: &Value, key: &str| v.get(key).and_then(Value::as_str).unwrap_or("").to_string();
    items
        .iter()
        .map(|v| NetworkProfile {
            name: field(v, "Name"),
            interface_alias: field(v, "InterfaceAlias"),
            category: field(v, "NetworkCategory"),
        })
        .collect()
}

#[tauri::command]
pub async fn collab_network_check(state: State<'_, CollabState>) -> Result<NetworkCheck, String> {
    let (hosting_port, announcing) = {
        let rt = state.lock().await;
        (
            rt.host.as_ref().map(|h| h.handle.bound_port),
            rt.host.as_ref().is_some_and(|h| h.advert.is_some()),
        )
    };
    let profiles = tauri::async_runtime::spawn_blocking(network_profiles)
        .await
        .unwrap_or_default();
    Ok(NetworkCheck {
        addresses: net::lan_addresses(),
        profiles,
        hosting_port,
        announcing,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_file_names_stay_inside_the_folder() {
        assert_eq!(safe_file_name("intro.mp4"), "intro.mp4");
        assert_eq!(safe_file_name("../../evil.mp4"), "_.._evil.mp4");
        assert_eq!(safe_file_name("C:\\Windows\\x.png"), "C__Windows_x.png");
        assert_eq!(safe_file_name("..."), "file");
        assert_eq!(safe_file_name(""), "file");
    }

    #[test]
    fn lists_only_media_a_few_levels_deep() {
        let root = std::env::temp_dir().join(format!("lumenlive-shared-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("a/b/c/d")).unwrap();
        std::fs::write(root.join("intro.mp4"), b"x").unwrap();
        std::fs::write(root.join("notes.txt"), b"x").unwrap();
        std::fs::write(root.join("a/logo.png"), b"x").unwrap();
        std::fs::write(root.join("a/b/c/d/deep.png"), b"x").unwrap();
        let mut rels: Vec<String> = list_shared(&root).into_iter().map(|f| f.rel).collect();
        rels.sort();
        assert_eq!(rels, vec!["a/logo.png", "intro.mp4"]);
    }

    #[test]
    fn parses_one_or_many_network_profiles() {
        let one = r#"{"Name":"Church","InterfaceAlias":"Wi-Fi","NetworkCategory":"Public"}"#;
        let p = parse_profiles(one);
        assert_eq!(p.len(), 1);
        assert_eq!(p[0].category, "Public");

        let many = r#"[{"Name":"A","InterfaceAlias":"Ethernet","NetworkCategory":"Private"},
                       {"Name":"B","InterfaceAlias":"Wi-Fi","NetworkCategory":"Public"}]"#;
        assert_eq!(parse_profiles(many).len(), 2);
        assert!(parse_profiles("").is_empty());
        assert!(parse_profiles("garbage").is_empty());
    }
}
