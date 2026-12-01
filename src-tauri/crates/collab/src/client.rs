//! The collaborator side: connect to a host, prove who we are, and forward
//! what the host sends to the app.
//!
//! The connection only succeeds against the pinned certificate. Pings are
//! answered here; everything else the host sends is passed to the app as-is.

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use rustls::pki_types::ServerName;
use serde::Serialize;
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio::time::timeout;
use tokio_rustls::TlsConnector;
use tokio_tungstenite::tungstenite::Message;

use crate::protocol::{ClientMsg, HostMsg, PROTOCOL_VERSION};
use crate::tls::{fingerprint_of, pinned_client_config, Pin, SERVER_NAME};
use crate::transfer::{FileEvent, FileMsg, Transfers};
use crate::ws_config;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(6);
/// The host pings every 15 s; three silent intervals means it's gone.
const HOST_TIMEOUT: Duration = Duration::from_secs(45);
const CHECK_INTERVAL: Duration = Duration::from_secs(5);

/// What this device tells the host about itself.
#[derive(Debug, Clone)]
pub struct JoinParams {
    pub device_id: String,
    pub device_name: String,
    pub user_name: Option<String>,
    pub licence_token: String,
    pub join_code: String,
}

/// Why the connection ended (or never started).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum Disconnect {
    /// Couldn't open a TCP connection: wrong address, firewall, client
    /// isolation, or the host isn't running.
    Unreachable { message: String },
    /// Something answered, but not with the pinned certificate.
    CertificateMismatch,
    /// TLS or WebSocket setup failed for another reason.
    Handshake { message: String },
    /// The host closed the connection.
    Closed,
    /// No word from the host for too long.
    TimedOut,
    /// We left.
    Left,
}

/// Callbacks into the app.
pub trait ClientEvents: Send + Sync + 'static {
    /// TLS is up with the host at `addr`, whose full certificate fingerprint
    /// is given (so the app can remember both, and reconnect there later).
    fn connected(&self, fingerprint_hex: String, addr: SocketAddr);
    fn message(&self, msg: HostMsg);
    fn disconnected(&self, reason: Disconnect);
    /// Media sync with the host (see `transfer`).
    fn file_event(&self, event: FileEvent);
}

enum Command {
    Send(ClientMsg),
    Leave,
}

pub struct ClientHandle {
    tx: mpsc::UnboundedSender<Command>,
}

impl ClientHandle {
    /// Send a co-host admin action to the host.
    pub fn send_admin(&self, action: serde_json::Value) {
        let _ = self.tx.send(Command::Send(ClientMsg::Admin { action }));
    }

    /// Send a schedule edit for the host to check and apply.
    pub fn send_op(&self, payload: serde_json::Value) {
        let _ = self.tx.send(Command::Send(ClientMsg::Op { payload }));
    }

    /// Tell the host what this collaborator is viewing and editing.
    pub fn send_presence(&self, payload: serde_json::Value) {
        let _ = self.tx.send(Command::Send(ClientMsg::Presence { payload }));
    }

    /// Ask the host to put something on its output.
    pub fn send_live(&self, payload: serde_json::Value) {
        let _ = self.tx.send(Command::Send(ClientMsg::Live { payload }));
    }

    /// Ask the host to accept a file into its shared folder.
    pub fn send_upload(&self, payload: serde_json::Value) {
        let _ = self.tx.send(Command::Send(ClientMsg::Upload { payload }));
    }

    /// Ask the host for previews of shared-folder files.
    pub fn send_thumbs(&self, payload: serde_json::Value) {
        let _ = self.tx.send(Command::Send(ClientMsg::Thumbs { payload }));
    }

    /// Send a file-transfer message to the host.
    pub fn send_file(&self, msg: FileMsg) {
        let _ = self.tx.send(Command::Send(ClientMsg::File { msg }));
    }

    pub fn leave(&self) {
        let _ = self.tx.send(Command::Leave);
    }
}

impl Drop for ClientHandle {
    fn drop(&mut self) {
        self.leave();
    }
}

/// Start connecting in the background. Progress and the outcome arrive
/// through `events`.
pub fn connect(
    addr: SocketAddr,
    pin: Pin,
    params: JoinParams,
    events: Arc<dyn ClientEvents>,
    transfers: Arc<Transfers>,
) -> ClientHandle {
    let (tx, rx) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        let reason = run(addr, pin, params, events.clone(), rx, transfers).await;
        events.disconnected(reason);
    });
    ClientHandle { tx }
}

fn is_pin_mismatch(err: &std::io::Error) -> bool {
    err.get_ref()
        .and_then(|inner| inner.downcast_ref::<rustls::Error>())
        .is_some_and(|e| matches!(e, rustls::Error::InvalidCertificate(_)))
}

type HostStream = tokio_tungstenite::WebSocketStream<tokio_rustls::client::TlsStream<TcpStream>>;

/// TCP → pinned TLS → `WebSocket`. Reports the observed certificate
/// fingerprint through `events` once TLS is up.
async fn establish(
    addr: SocketAddr,
    pin: Pin,
    events: &Arc<dyn ClientEvents>,
) -> Result<HostStream, Disconnect> {
    let tcp = match timeout(CONNECT_TIMEOUT, TcpStream::connect(addr)).await {
        Ok(Ok(tcp)) => tcp,
        Ok(Err(e)) => {
            return Err(Disconnect::Unreachable {
                message: e.to_string(),
            })
        }
        Err(_) => {
            return Err(Disconnect::Unreachable {
                message: "timed out".into(),
            })
        }
    };
    let config = pinned_client_config(pin).map_err(|e| Disconnect::Handshake {
        message: e.to_string(),
    })?;
    let server_name = ServerName::try_from(SERVER_NAME).map_err(|_| Disconnect::Handshake {
        message: "invalid server name".into(),
    })?;
    let tls = match timeout(
        CONNECT_TIMEOUT,
        TlsConnector::from(config).connect(server_name, tcp),
    )
    .await
    {
        Ok(Ok(tls)) => tls,
        Ok(Err(e)) if is_pin_mismatch(&e) => return Err(Disconnect::CertificateMismatch),
        Ok(Err(e)) => {
            return Err(Disconnect::Handshake {
                message: e.to_string(),
            })
        }
        Err(_) => {
            return Err(Disconnect::Handshake {
                message: "TLS handshake timed out".into(),
            })
        }
    };
    if let Some(cert) = tls.get_ref().1.peer_certificates().and_then(|c| c.first()) {
        events.connected(data_encoding::HEXLOWER.encode(&fingerprint_of(cert)), addr);
    }

    let url = format!("wss://{SERVER_NAME}/collab");
    match timeout(
        CONNECT_TIMEOUT,
        tokio_tungstenite::client_async_with_config(url, tls, Some(ws_config())),
    )
    .await
    {
        Ok(Ok((ws, _response))) => Ok(ws),
        Ok(Err(e)) => Err(Disconnect::Handshake {
            message: e.to_string(),
        }),
        Err(_) => Err(Disconnect::Handshake {
            message: "WebSocket handshake timed out".into(),
        }),
    }
}

async fn run(
    addr: SocketAddr,
    pin: Pin,
    params: JoinParams,
    events: Arc<dyn ClientEvents>,
    mut commands: mpsc::UnboundedReceiver<Command>,
    transfers: Arc<Transfers>,
) -> Disconnect {
    let ws = match establish(addr, pin, &events).await {
        Ok(ws) => ws,
        Err(reason) => return reason,
    };
    let (mut sink, mut incoming) = ws.split();

    let hello = ClientMsg::Hello {
        protocol_version: PROTOCOL_VERSION,
        device_id: params.device_id,
        device_name: params.device_name,
        user_name: params.user_name,
        licence_token: params.licence_token,
        join_code: params.join_code,
    };
    let Ok(text) = serde_json::to_string(&hello) else {
        return Disconnect::Handshake {
            message: "could not encode hello".into(),
        };
    };
    if sink.send(Message::text(text)).await.is_err() {
        return Disconnect::Closed;
    }

    let mut check = tokio::time::interval(CHECK_INTERVAL);
    let mut last_heard = Instant::now();
    loop {
        tokio::select! {
            msg = incoming.next() => match msg {
                Some(Ok(Message::Text(text))) => {
                    last_heard = Instant::now();
                    match serde_json::from_str::<HostMsg>(text.as_str()) {
                        Ok(HostMsg::Ping { nonce }) => {
                            let pong = serde_json::to_string(&ClientMsg::Pong { nonce })
                                .unwrap_or_default();
                            if sink.send(Message::text(pong)).await.is_err() {
                                return Disconnect::Closed;
                            }
                        }
                        Ok(HostMsg::File { msg }) => {
                            let mut replies = Vec::new();
                            transfers.handle(msg, |m| replies.push(m), |e| events.file_event(e));
                            for msg in replies {
                                let text = serde_json::to_string(&ClientMsg::File { msg })
                                    .unwrap_or_default();
                                if sink.send(Message::text(text)).await.is_err() {
                                    return Disconnect::Closed;
                                }
                            }
                        }
                        Ok(msg) => events.message(msg),
                        Err(e) => log::warn!("[collab] ignoring malformed host message: {e}"),
                    }
                }
                Some(Ok(Message::Close(_)) | Err(_)) | None => return Disconnect::Closed,
                Some(Ok(_)) => last_heard = Instant::now(),
            },
            cmd = commands.recv() => match cmd {
                Some(Command::Send(msg)) => {
                    let text = serde_json::to_string(&msg).unwrap_or_default();
                    if sink.send(Message::text(text)).await.is_err() {
                        return Disconnect::Closed;
                    }
                }
                Some(Command::Leave) | None => {
                    let bye = serde_json::to_string(&ClientMsg::Bye).unwrap_or_default();
                    let _ = sink.send(Message::text(bye)).await;
                    let _ = sink.close().await;
                    return Disconnect::Left;
                }
            },
            _ = check.tick() => {
                if last_heard.elapsed() > HOST_TIMEOUT {
                    return Disconnect::TimedOut;
                }
            }
        }
    }
}
