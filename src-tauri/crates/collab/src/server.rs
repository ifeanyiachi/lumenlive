//! The host side: accepts collaborators over TLS `WebSocket`s and relays what
//! the host app publishes to them.
//!
//! This is the security gate and the transport, not the authority. It checks
//! what must never be left to a webview — protocol version, join code (rate
//! limited), licence signature — then hands the join request to the host app,
//! which applies the collaboration policy and answers with
//! [`HostHandle::resolve`]. Schedules, live state and presence are opaque JSON
//! from the host app; the latest of each is cached so a new joiner gets them
//! at once. Collaborators' edits and presence are relayed to the host app
//! only from accepted peers, within a per-connection message budget.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use serde_json::Value;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, watch};
use tokio::time::timeout;
use tokio_rustls::TlsAcceptor;
use tokio_tungstenite::tungstenite::Message;

use crate::error::CollabError;
use crate::protocol::{ClientMsg, HostMsg, RefusalReason, PROTOCOL_VERSION};
use crate::ratelimit::{codes_match, MessageBudget, RateLimiter, PULLS_PER_SECOND, PULL_BURST};
use crate::tls::HostIdentity;
use crate::transfer::{FileEvent, FileMsg, Transfers};
use crate::ws_config;

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
const PING_INTERVAL: Duration = Duration::from_secs(15);
/// A peer that hasn't answered for this long is gone (three missed pings).
const PEER_TIMEOUT: Duration = Duration::from_secs(45);
pub const DEFAULT_MAX_PEERS: usize = 64;

/// What the host learned from a joiner's licence token.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LicenceInfo {
    pub valid: bool,
    /// Why verification failed (`ok` when valid).
    pub reason: String,
    pub tier: Option<String>,
    pub features: Vec<String>,
    /// The licence seat's team, or `None` for an individual licence (and for
    /// tokens issued before `LumenBO` added the organization claim).
    pub team_org_id: Option<String>,
}

/// Verifies `(licence_token, device_id)`. The app passes the real offline
/// verifier; tests pass a fake.
pub type LicenceVerifier = Arc<dyn Fn(&str, &str) -> LicenceInfo + Send + Sync>;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JoinRequest {
    pub conn_id: String,
    pub device_id: String,
    pub device_name: String,
    pub user_name: Option<String>,
    pub remote_ip: String,
    pub licence: LicenceInfo,
}

/// Callbacks into the host app.
pub trait HostEvents: Send + Sync + 'static {
    /// A joiner passed the code + licence gate; the app must call
    /// [`HostHandle::resolve`] for `req.conn_id`.
    fn join_request(&self, req: JoinRequest);
    /// A connection ended (left, dropped, refused, or kicked).
    fn peer_left(&self, conn_id: &str, device_id: &str);
    /// An accepted peer asked to manage the session. Relayed as-is: the host
    /// app decides whether that peer may do it.
    fn peer_action(&self, conn_id: &str, device_id: &str, action: Value);
    /// An accepted peer sent a schedule edit, a presence update or a go-live
    /// request. Relayed
    /// as-is: the host app validates it and applies its own rules.
    fn peer_message(&self, conn_id: &str, device_id: &str, kind: PeerMessageKind, payload: Value);
    /// Media sync with an accepted peer (see `transfer`).
    fn file_event(&self, conn_id: &str, event: FileEvent);
}

/// What an accepted peer's relayed message is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PeerMessageKind {
    Op,
    Presence,
    Live,
    Upload,
    Thumbs,
}

#[derive(Debug, Clone)]
pub enum JoinDecision {
    Accept {
        role: String,
    },
    /// Valid, but the host must approve this new device first.
    Pending,
    Refuse(RefusalReason),
}

pub struct HostConfig {
    pub port: u16,
    pub host_id: String,
    pub session_name: String,
    pub join_code: String,
    pub identity: HostIdentity,
    pub verify_licence: LicenceVerifier,
    pub max_peers: usize,
    /// Media sync, shared with the app's commands.
    pub transfers: Arc<Transfers>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum PeerStatus {
    /// Waiting for the host app's decision.
    Awaiting,
    /// Waiting for the host user to approve.
    Pending,
    Accepted,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerInfo {
    pub conn_id: String,
    pub device_id: String,
    pub device_name: String,
    pub user_name: Option<String>,
    pub remote_ip: String,
    pub status: PeerStatus,
    pub role: Option<String>,
}

enum Outgoing {
    Text(Arc<str>),
    Close,
}

struct Peer {
    info: PeerInfo,
    tx: mpsc::UnboundedSender<Outgoing>,
}

struct State {
    session_name: String,
    join_code: String,
    peers: HashMap<String, Peer>,
    seq: u64,
    snapshot: Option<Arc<str>>,
    live: Option<Arc<str>>,
    presence: Option<Arc<str>>,
    resources: Option<Arc<str>>,
    catalog: Option<Arc<str>>,
}

struct Shared {
    host_id: String,
    max_peers: usize,
    state: Mutex<State>,
    limiter: Mutex<RateLimiter>,
}

impl Shared {
    fn state(&self) -> MutexGuard<'_, State> {
        // A panic while holding the lock shouldn't take collaboration down.
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn limiter(&self) -> MutexGuard<'_, RateLimiter> {
        self.limiter
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

fn encode(msg: &HostMsg) -> Arc<str> {
    // HostMsg always serializes; the fallback is unreachable in practice.
    Arc::from(serde_json::to_string(msg).unwrap_or_default())
}

/// A running host. Dropping it stops the server and disconnects everyone.
pub struct HostHandle {
    shared: Arc<Shared>,
    shutdown: watch::Sender<bool>,
    pub bound_port: u16,
}

impl HostHandle {
    /// Answer a join request.
    pub fn resolve(&self, conn_id: &str, decision: JoinDecision) -> bool {
        let mut state = self.shared.state();
        let session_name = state.session_name.clone();
        let cached = [
            state.snapshot.clone(),
            state.live.clone(),
            state.presence.clone(),
            state.resources.clone(),
            state.catalog.clone(),
        ];
        let Some(peer) = state.peers.get_mut(conn_id) else {
            return false;
        };
        match decision {
            JoinDecision::Accept { role } => {
                peer.info.status = PeerStatus::Accepted;
                peer.info.role = Some(role.clone());
                let _ = peer.tx.send(Outgoing::Text(encode(&HostMsg::Welcome {
                    host_id: self.shared.host_id.clone(),
                    session_name,
                    role,
                })));
                for text in cached.into_iter().flatten() {
                    let _ = peer.tx.send(Outgoing::Text(text));
                }
            }
            JoinDecision::Pending => {
                peer.info.status = PeerStatus::Pending;
                let _ = peer.tx.send(Outgoing::Text(encode(&HostMsg::Pending)));
            }
            JoinDecision::Refuse(reason) => {
                let _ = peer
                    .tx
                    .send(Outgoing::Text(encode(&HostMsg::Refused { reason })));
                let _ = peer.tx.send(Outgoing::Close);
            }
        }
        true
    }

    fn broadcast(state: &State, text: &Arc<str>) {
        for peer in state.peers.values() {
            if peer.info.status == PeerStatus::Accepted {
                let _ = peer.tx.send(Outgoing::Text(text.clone()));
            }
        }
    }

    /// Replace the shared schedule and send it to every accepted peer.
    pub fn publish_snapshot(&self, payload: Value) {
        let mut state = self.shared.state();
        state.seq += 1;
        let text = encode(&HostMsg::Snapshot {
            seq: state.seq,
            payload,
        });
        Self::broadcast(&state, &text);
        state.snapshot = Some(text);
    }

    /// Replace the live state and send it to every accepted peer.
    pub fn publish_live(&self, payload: Value) {
        let mut state = self.shared.state();
        state.seq += 1;
        let text = encode(&HostMsg::Live {
            seq: state.seq,
            payload,
        });
        Self::broadcast(&state, &text);
        state.live = Some(text);
    }

    /// Replace the presence state (who's here, edit locks, editing rules) and
    /// send it to every accepted peer.
    pub fn publish_presence(&self, payload: Value) {
        let mut state = self.shared.state();
        state.seq += 1;
        let text = encode(&HostMsg::Presence {
            seq: state.seq,
            payload,
        });
        Self::broadcast(&state, &text);
        state.presence = Some(text);
    }

    /// Replace the resources the shared schedule needs and send them to every
    /// accepted peer.
    pub fn publish_resources(&self, payload: Value) {
        let mut state = self.shared.state();
        state.seq += 1;
        let text = encode(&HostMsg::Resources {
            seq: state.seq,
            payload,
        });
        Self::broadcast(&state, &text);
        state.resources = Some(text);
    }

    /// Replace the shared-folder catalog and send it to every accepted peer.
    pub fn publish_catalog(&self, payload: Value) {
        let mut state = self.shared.state();
        state.seq += 1;
        let text = encode(&HostMsg::Catalog {
            seq: state.seq,
            payload,
        });
        Self::broadcast(&state, &text);
        state.catalog = Some(text);
    }

    /// Send a file-transfer message to one accepted peer.
    pub fn send_file(&self, conn_id: &str, msg: FileMsg) -> bool {
        self.send_to_accepted(conn_id, &HostMsg::File { msg })
    }

    /// Send a message to one accepted peer; `false` if it isn't one.
    fn send_to_accepted(&self, conn_id: &str, msg: &HostMsg) -> bool {
        let state = self.shared.state();
        let Some(peer) = state.peers.get(conn_id) else {
            return false;
        };
        if peer.info.status != PeerStatus::Accepted {
            return false;
        }
        let _ = peer.tx.send(Outgoing::Text(encode(msg)));
        true
    }

    /// Send co-host admin state to one accepted peer.
    pub fn send_admin(&self, conn_id: &str, payload: Value) -> bool {
        self.send_to_accepted(conn_id, &HostMsg::Admin { payload })
    }

    /// Tell one accepted peer what became of one of its edits.
    pub fn send_op_result(&self, conn_id: &str, payload: Value) -> bool {
        self.send_to_accepted(conn_id, &HostMsg::OpResult { payload })
    }

    pub fn set_role(&self, conn_id: &str, role: &str) -> bool {
        let mut state = self.shared.state();
        let Some(peer) = state.peers.get_mut(conn_id) else {
            return false;
        };
        peer.info.role = Some(role.to_string());
        if peer.info.status == PeerStatus::Accepted {
            let _ = peer.tx.send(Outgoing::Text(encode(&HostMsg::Role {
                role: role.to_string(),
            })));
        }
        true
    }

    pub fn kick(&self, conn_id: &str, reason: &str) -> bool {
        let state = self.shared.state();
        let Some(peer) = state.peers.get(conn_id) else {
            return false;
        };
        let _ = peer.tx.send(Outgoing::Text(encode(&HostMsg::Kicked {
            reason: reason.to_string(),
        })));
        let _ = peer.tx.send(Outgoing::Close);
        true
    }

    /// Applies to joins from now on; connected peers are unaffected.
    pub fn set_join_code(&self, code: &str) {
        self.shared.state().join_code = code.to_string();
    }

    pub fn set_session_name(&self, name: &str) {
        self.shared.state().session_name = name.to_string();
    }

    pub fn peers(&self) -> Vec<PeerInfo> {
        let mut peers: Vec<PeerInfo> = self
            .shared
            .state()
            .peers
            .values()
            .map(|p| p.info.clone())
            .collect();
        peers.sort_by(|a, b| a.device_name.cmp(&b.device_name));
        peers
    }

    pub fn stop(&self) {
        let _ = self.shutdown.send(true);
    }
}

impl Drop for HostHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Bind the port and start accepting collaborators.
pub async fn start_host(
    config: HostConfig,
    events: Arc<dyn HostEvents>,
) -> Result<HostHandle, CollabError> {
    let acceptor = TlsAcceptor::from(config.identity.server_config()?);
    let addr = SocketAddr::from(([0, 0, 0, 0], config.port));
    let listener = TcpListener::bind(addr)
        .await
        .map_err(|e| CollabError::Bind {
            port: config.port,
            message: e.to_string(),
        })?;
    let bound_port = listener.local_addr()?.port();

    let shared = Arc::new(Shared {
        host_id: config.host_id,
        max_peers: config.max_peers,
        state: Mutex::new(State {
            session_name: config.session_name,
            join_code: config.join_code,
            peers: HashMap::new(),
            seq: 0,
            snapshot: None,
            live: None,
            presence: None,
            resources: None,
            catalog: None,
        }),
        limiter: Mutex::new(RateLimiter::default()),
    });
    let (shutdown, shutdown_rx) = watch::channel(false);

    let ctx = ConnCtx {
        shared: shared.clone(),
        events,
        verify: config.verify_licence,
        acceptor,
        transfers: config.transfers,
    };
    tokio::spawn(accept_loop(listener, ctx, shutdown_rx));
    log::info!("[collab] hosting on port {bound_port}");

    Ok(HostHandle {
        shared,
        shutdown,
        bound_port,
    })
}

#[derive(Clone)]
struct ConnCtx {
    shared: Arc<Shared>,
    events: Arc<dyn HostEvents>,
    verify: LicenceVerifier,
    acceptor: TlsAcceptor,
    transfers: Arc<Transfers>,
}

async fn accept_loop(listener: TcpListener, ctx: ConnCtx, mut shutdown: watch::Receiver<bool>) {
    loop {
        tokio::select! {
            accepted = listener.accept() => match accepted {
                Ok((stream, addr)) => {
                    let ctx = ctx.clone();
                    let shutdown = shutdown.clone();
                    tokio::spawn(async move {
                        if let Err(e) = handle_conn(stream, addr, ctx, shutdown).await {
                            log::debug!("[collab] connection from {addr} ended: {e}");
                        }
                    });
                }
                Err(e) => log::warn!("[collab] accept failed: {e}"),
            },
            _ = shutdown.changed() => break,
        }
    }
    log::info!("[collab] host stopped");
}

/// Run the gate for a new connection. `Ok` means admitted, pending the host
/// app's decision.
fn admit(
    ctx: &ConnCtx,
    ip: IpAddr,
    hello: ClientMsg,
) -> Result<(String, PeerInfo, LicenceInfo), RefusalReason> {
    let ClientMsg::Hello {
        protocol_version,
        device_id,
        device_name,
        user_name,
        licence_token,
        join_code,
    } = hello
    else {
        return Err(RefusalReason::Protocol);
    };
    if protocol_version != PROTOCOL_VERSION {
        return Err(RefusalReason::Protocol);
    }
    let now = Instant::now();
    if ctx.shared.limiter().is_locked(ip, now) {
        return Err(RefusalReason::RateLimited);
    }
    let expected = ctx.shared.state().join_code.clone();
    if !codes_match(join_code.trim(), &expected) {
        ctx.shared.limiter().record_failure(ip, now);
        return Err(RefusalReason::WrongCode);
    }
    ctx.shared.limiter().record_success(ip);

    let licence = (ctx.verify)(&licence_token, &device_id);
    if !licence.valid {
        return Err(RefusalReason::NoLicence);
    }
    let conn_id = uuid::Uuid::new_v4().to_string();
    let info = PeerInfo {
        conn_id: conn_id.clone(),
        device_id,
        device_name,
        user_name,
        remote_ip: ip.to_string(),
        status: PeerStatus::Awaiting,
        role: None,
    };
    Ok((conn_id, info, licence))
}

fn is_accepted(shared: &Shared, conn_id: &str) -> bool {
    shared
        .state()
        .peers
        .get(conn_id)
        .is_some_and(|p| p.info.status == PeerStatus::Accepted)
}

/// Handle one text frame from a connected peer. Returns `false` when the peer
/// said goodbye.
fn on_client_text(
    ctx: &ConnCtx,
    budget: &mut MessageBudget,
    pulls: &mut MessageBudget,
    conn_id: &str,
    device_id: &str,
    text: &str,
) -> bool {
    match serde_json::from_str::<ClientMsg>(text) {
        Ok(ClientMsg::Bye) => return false,
        // Only accepted peers may ask for anything; whether this one may do
        // *this* is the host app's call.
        Ok(ClientMsg::Admin { action }) if is_accepted(&ctx.shared, conn_id) => {
            ctx.events.peer_action(conn_id, device_id, action);
        }
        Ok(ClientMsg::Op { payload }) if is_accepted(&ctx.shared, conn_id) => {
            relay(
                ctx,
                budget,
                conn_id,
                device_id,
                PeerMessageKind::Op,
                payload,
            );
        }
        Ok(ClientMsg::Presence { payload }) if is_accepted(&ctx.shared, conn_id) => {
            relay(
                ctx,
                budget,
                conn_id,
                device_id,
                PeerMessageKind::Presence,
                payload,
            );
        }
        Ok(ClientMsg::Live { payload }) if is_accepted(&ctx.shared, conn_id) => {
            relay(
                ctx,
                budget,
                conn_id,
                device_id,
                PeerMessageKind::Live,
                payload,
            );
        }
        Ok(ClientMsg::Upload { payload }) if is_accepted(&ctx.shared, conn_id) => {
            relay(
                ctx,
                budget,
                conn_id,
                device_id,
                PeerMessageKind::Upload,
                payload,
            );
        }
        Ok(ClientMsg::Thumbs { payload }) if is_accepted(&ctx.shared, conn_id) => {
            relay(
                ctx,
                budget,
                conn_id,
                device_id,
                PeerMessageKind::Thumbs,
                payload,
            );
        }
        Ok(ClientMsg::File { msg }) if is_accepted(&ctx.shared, conn_id) => {
            on_file(ctx, pulls, conn_id, msg);
        }
        // Pongs only refresh `last_heard` (done by the caller).
        _ => {}
    }
    true
}

/// A media-sync message from an accepted peer. Pulls (each costs a disk read)
/// are budgeted; everything else is answered by `Transfers` or reported to
/// the app.
fn on_file(ctx: &ConnCtx, pulls: &mut MessageBudget, conn_id: &str, msg: FileMsg) {
    if matches!(msg, FileMsg::Pull { .. }) && !pulls.take(Instant::now()) {
        log::warn!("[collab] dropping a file pull from {conn_id}: too many");
        return;
    }
    let tx = ctx.shared.state().peers.get(conn_id).map(|p| p.tx.clone());
    ctx.transfers.handle(
        msg,
        |reply| {
            if let Some(tx) = &tx {
                let _ = tx.send(Outgoing::Text(encode(&HostMsg::File { msg: reply })));
            }
        },
        |event| ctx.events.file_event(conn_id, event),
    );
}

/// Pass an accepted peer's edit or presence message to the host app, unless
/// the peer has spent its message budget (then it's dropped: the client
/// resyncs from the next snapshot, so nothing is left inconsistent).
fn relay(
    ctx: &ConnCtx,
    budget: &mut MessageBudget,
    conn_id: &str,
    device_id: &str,
    kind: PeerMessageKind,
    payload: Value,
) {
    if budget.take(Instant::now()) {
        ctx.events.peer_message(conn_id, device_id, kind, payload);
    } else {
        log::warn!("[collab] dropping {kind:?} from {conn_id}: too many messages");
    }
}

type PeerStream = tokio_tungstenite::WebSocketStream<tokio_rustls::server::TlsStream<TcpStream>>;

/// TLS, then the `WebSocket` upgrade, each bounded by the handshake timeout so
/// a silent client can't hold a connection slot.
async fn open_ws(stream: TcpStream, acceptor: &TlsAcceptor) -> Result<PeerStream, CollabError> {
    let tls = timeout(HANDSHAKE_TIMEOUT, acceptor.accept(stream))
        .await
        .map_err(|_| CollabError::Other("TLS handshake timed out".into()))??;
    timeout(
        HANDSHAKE_TIMEOUT,
        tokio_tungstenite::accept_async_with_config(tls, Some(ws_config())),
    )
    .await
    .map_err(|_| CollabError::Other("WebSocket handshake timed out".into()))?
    .map_err(|e| CollabError::Other(e.to_string()))
}

async fn handle_conn(
    stream: TcpStream,
    addr: SocketAddr,
    ctx: ConnCtx,
    mut shutdown: watch::Receiver<bool>,
) -> Result<(), CollabError> {
    let ws = open_ws(stream, &ctx.acceptor).await?;
    let (mut sink, mut incoming) = ws.split();

    let hello = match timeout(HANDSHAKE_TIMEOUT, incoming.next()).await {
        Ok(Some(Ok(Message::Text(text)))) => serde_json::from_str::<ClientMsg>(text.as_str())
            .map_err(|_| CollabError::Other("malformed hello".into()))?,
        _ => return Err(CollabError::Other("no hello".into())),
    };

    let refuse = |reason: RefusalReason| Message::text(&*encode(&HostMsg::Refused { reason }));
    let (conn_id, info, licence) = match admit(&ctx, addr.ip(), hello) {
        Ok(admitted) => admitted,
        Err(reason) => {
            let _ = sink.send(refuse(reason)).await;
            let _ = sink.close().await;
            return Ok(());
        }
    };

    let (tx, mut rx) = mpsc::unbounded_channel();
    // Register under the lock, but decide before awaiting: the guard must not
    // live across an await point.
    let registered = {
        let mut state = ctx.shared.state();
        if state.peers.len() >= ctx.shared.max_peers {
            false
        } else {
            state.peers.insert(
                conn_id.clone(),
                Peer {
                    info: info.clone(),
                    tx,
                },
            );
            true
        }
    };
    if !registered {
        let _ = sink.send(refuse(RefusalReason::Full)).await;
        let _ = sink.close().await;
        return Ok(());
    }
    ctx.events.join_request(JoinRequest {
        conn_id: conn_id.clone(),
        device_id: info.device_id.clone(),
        device_name: info.device_name.clone(),
        user_name: info.user_name.clone(),
        remote_ip: info.remote_ip.clone(),
        licence,
    });

    let mut ping = tokio::time::interval(PING_INTERVAL);
    ping.tick().await;
    let mut last_heard = Instant::now();
    let mut nonce: u64 = 0;
    let mut budget = MessageBudget::new(last_heard);
    let mut pulls = MessageBudget::with_rate(last_heard, PULL_BURST, PULLS_PER_SECOND);
    loop {
        tokio::select! {
            out = rx.recv() => match out {
                Some(Outgoing::Text(text)) => {
                    if sink.send(Message::text(&*text)).await.is_err() { break; }
                }
                Some(Outgoing::Close) | None => {
                    let _ = sink.close().await;
                    break;
                }
            },
            msg = incoming.next() => match msg {
                Some(Ok(Message::Text(text))) => {
                    last_heard = Instant::now();
                    if !on_client_text(&ctx, &mut budget, &mut pulls, &conn_id, &info.device_id, text.as_str()) {
                        break;
                    }
                }
                Some(Ok(Message::Close(_)) | Err(_)) | None => break,
                Some(Ok(_)) => last_heard = Instant::now(),
            },
            _ = ping.tick() => {
                if last_heard.elapsed() > PEER_TIMEOUT { break; }
                nonce += 1;
                if sink.send(Message::text(&*encode(&HostMsg::Ping { nonce }))).await.is_err() {
                    break;
                }
            },
            _ = shutdown.changed() => {
                let _ = sink.send(Message::text(&*encode(&HostMsg::Kicked {
                    reason: "host-stopped".into(),
                }))).await;
                let _ = sink.close().await;
                break;
            }
        }
    }

    ctx.shared.state().peers.remove(&conn_id);
    ctx.events.peer_left(&conn_id, &info.device_id);
    Ok(())
}
