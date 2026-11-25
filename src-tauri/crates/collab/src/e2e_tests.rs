//! Host + client over real loopback TLS `WebSocket`s.

use std::net::{Ipv4Addr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use serde_json::json;
use tokio::sync::mpsc;
use tokio::time::timeout;

use crate::client::{self, ClientEvents, ClientHandle, Disconnect, JoinParams};
use crate::protocol::{HostMsg, RefusalReason};
use crate::ratelimit::MAX_FAILURES;
use crate::server::{
    start_host, HostConfig, HostEvents, HostHandle, JoinDecision, JoinRequest, LicenceInfo,
    PeerStatus, DEFAULT_MAX_PEERS,
};
use crate::tls::{HostIdentity, Pin};

const CODE: &str = "123456";
const WAIT: Duration = Duration::from_secs(5);

#[derive(Debug)]
enum HostEvent {
    Join(JoinRequest),
    Left(String),
    Action(String, String, serde_json::Value),
}

struct HostTap(mpsc::UnboundedSender<HostEvent>);

impl HostEvents for HostTap {
    fn join_request(&self, req: JoinRequest) {
        let _ = self.0.send(HostEvent::Join(req));
    }
    fn peer_left(&self, conn_id: &str, _device_id: &str) {
        let _ = self.0.send(HostEvent::Left(conn_id.to_string()));
    }
    fn peer_action(&self, conn_id: &str, device_id: &str, action: serde_json::Value) {
        let _ = self.0.send(HostEvent::Action(
            conn_id.to_string(),
            device_id.to_string(),
            action,
        ));
    }
}

#[derive(Debug, PartialEq)]
enum ClientEvent {
    Connected(String),
    Msg(HostMsg),
    Gone(Disconnect),
}

struct ClientTap(mpsc::UnboundedSender<ClientEvent>);

impl ClientEvents for ClientTap {
    fn connected(&self, fingerprint_hex: String) {
        let _ = self.0.send(ClientEvent::Connected(fingerprint_hex));
    }
    fn message(&self, msg: HostMsg) {
        let _ = self.0.send(ClientEvent::Msg(msg));
    }
    fn disconnected(&self, reason: Disconnect) {
        let _ = self.0.send(ClientEvent::Gone(reason));
    }
}

/// Licence "tokens" in these tests are just `valid` / anything else.
fn fake_verifier() -> crate::server::LicenceVerifier {
    Arc::new(|token: &str, _device: &str| LicenceInfo {
        valid: token == "valid",
        reason: if token == "valid" { "ok" } else { "signature" }.into(),
        tier: Some("pro".into()),
        features: vec!["collaboration".into()],
        team_org_id: None,
    })
}

struct Host {
    handle: HostHandle,
    identity: HostIdentity,
    events: mpsc::UnboundedReceiver<HostEvent>,
}

async fn host() -> Host {
    let identity = HostIdentity::generate().unwrap();
    let (tx, events) = mpsc::unbounded_channel();
    let handle = start_host(
        HostConfig {
            port: 0,
            host_id: "host-1".into(),
            session_name: "Main Hall".into(),
            join_code: CODE.into(),
            identity: identity.clone(),
            verify_licence: fake_verifier(),
            max_peers: DEFAULT_MAX_PEERS,
        },
        Arc::new(HostTap(tx)),
    )
    .await
    .unwrap();
    Host {
        handle,
        identity,
        events,
    }
}

impl Host {
    fn addr(&self) -> SocketAddr {
        SocketAddr::from((Ipv4Addr::LOCALHOST, self.handle.bound_port))
    }

    fn pin(&self) -> Pin {
        Pin::new(self.identity.fingerprint().to_vec()).unwrap()
    }

    async fn next(&mut self) -> HostEvent {
        timeout(WAIT, self.events.recv()).await.unwrap().unwrap()
    }
}

struct Client {
    handle: ClientHandle,
    events: mpsc::UnboundedReceiver<ClientEvent>,
}

impl Client {
    async fn next(&mut self) -> ClientEvent {
        timeout(WAIT, self.events.recv()).await.unwrap().unwrap()
    }

    /// Skip the `Connected` event and return the next one.
    async fn next_after_connect(&mut self) -> ClientEvent {
        match self.next().await {
            ClientEvent::Connected(_) => self.next().await,
            other => other,
        }
    }
}

fn join(addr: SocketAddr, pin: Pin, code: &str, token: &str) -> Client {
    let (tx, events) = mpsc::unbounded_channel();
    let handle = client::connect(
        addr,
        pin,
        JoinParams {
            device_id: "device-1".into(),
            device_name: "Laptop".into(),
            user_name: Some("Ada".into()),
            licence_token: token.into(),
            join_code: code.into(),
        },
        Arc::new(ClientTap(tx)),
    );
    Client { handle, events }
}

async fn joined(host: &mut Host) -> (Client, String) {
    let mut c = join(host.addr(), host.pin(), CODE, "valid");
    let HostEvent::Join(req) = host.next().await else {
        panic!("expected a join request")
    };
    host.handle.resolve(
        &req.conn_id,
        JoinDecision::Accept {
            role: "operator".into(),
        },
    );
    assert!(matches!(
        c.next_after_connect().await,
        ClientEvent::Msg(HostMsg::Welcome { .. })
    ));
    (c, req.conn_id)
}

#[tokio::test]
async fn accepted_joiner_gets_welcome_then_cached_state_then_updates() {
    let mut host = host().await;
    host.handle.publish_snapshot(json!({"schedule": "v1"}));
    host.handle.publish_live(json!({"itemId": "a"}));

    let mut c = join(host.addr(), host.pin(), CODE, "valid");
    let ClientEvent::Connected(fp) = c.next().await else {
        panic!("expected connected")
    };
    assert_eq!(fp, host.identity.fingerprint_hex());

    let HostEvent::Join(req) = host.next().await else {
        panic!("expected join request")
    };
    assert_eq!(req.device_id, "device-1");
    assert_eq!(req.user_name.as_deref(), Some("Ada"));
    assert!(req.licence.valid);
    assert_eq!(host.handle.peers()[0].status, PeerStatus::Awaiting);

    host.handle.resolve(
        &req.conn_id,
        JoinDecision::Accept {
            role: "operator".into(),
        },
    );
    assert_eq!(
        c.next().await,
        ClientEvent::Msg(HostMsg::Welcome {
            host_id: "host-1".into(),
            session_name: "Main Hall".into(),
            role: "operator".into(),
        })
    );
    assert_eq!(
        c.next().await,
        ClientEvent::Msg(HostMsg::Snapshot {
            seq: 1,
            payload: json!({"schedule": "v1"})
        })
    );
    assert_eq!(
        c.next().await,
        ClientEvent::Msg(HostMsg::Live {
            seq: 2,
            payload: json!({"itemId": "a"})
        })
    );

    host.handle.publish_snapshot(json!({"schedule": "v2"}));
    assert_eq!(
        c.next().await,
        ClientEvent::Msg(HostMsg::Snapshot {
            seq: 3,
            payload: json!({"schedule": "v2"})
        })
    );
    assert_eq!(host.handle.peers()[0].status, PeerStatus::Accepted);
}

#[tokio::test]
async fn awaiting_and_pending_peers_get_no_schedule() {
    let mut host = host().await;
    let mut c = join(host.addr(), host.pin(), CODE, "valid");
    let HostEvent::Join(req) = host.next().await else {
        panic!()
    };
    host.handle.publish_snapshot(json!({"secret": true}));
    host.handle.resolve(&req.conn_id, JoinDecision::Pending);
    assert_eq!(
        c.next_after_connect().await,
        ClientEvent::Msg(HostMsg::Pending)
    );

    host.handle.resolve(
        &req.conn_id,
        JoinDecision::Accept {
            role: "viewer".into(),
        },
    );
    // Only now does the (cached) snapshot arrive, right after the welcome.
    assert!(matches!(
        c.next().await,
        ClientEvent::Msg(HostMsg::Welcome { .. })
    ));
    assert!(matches!(
        c.next().await,
        ClientEvent::Msg(HostMsg::Snapshot { .. })
    ));
}

#[tokio::test]
async fn wrong_code_is_refused_and_rate_limited() {
    let host = host().await;
    for _ in 0..MAX_FAILURES {
        let mut c = join(host.addr(), host.pin(), "000000", "valid");
        assert_eq!(
            c.next_after_connect().await,
            ClientEvent::Msg(HostMsg::Refused {
                reason: RefusalReason::WrongCode
            })
        );
    }
    // Locked out now, even with the right code.
    let mut c = join(host.addr(), host.pin(), CODE, "valid");
    assert_eq!(
        c.next_after_connect().await,
        ClientEvent::Msg(HostMsg::Refused {
            reason: RefusalReason::RateLimited
        })
    );
}

#[tokio::test]
async fn invalid_licence_is_refused_before_the_app_hears_of_it() {
    let mut host = host().await;
    let mut c = join(host.addr(), host.pin(), CODE, "forged");
    assert_eq!(
        c.next_after_connect().await,
        ClientEvent::Msg(HostMsg::Refused {
            reason: RefusalReason::NoLicence
        })
    );
    assert!(timeout(Duration::from_millis(300), host.events.recv())
        .await
        .is_err());
}

#[tokio::test]
async fn wrong_certificate_pin_is_rejected() {
    let host = host().await;
    let other = HostIdentity::generate().unwrap();
    let mut c = join(
        host.addr(),
        Pin::new(other.fingerprint().to_vec()).unwrap(),
        CODE,
        "valid",
    );
    assert_eq!(
        c.next().await,
        ClientEvent::Gone(Disconnect::CertificateMismatch)
    );
}

#[tokio::test]
async fn unreachable_host_is_reported() {
    // Bind and drop to get a port nothing listens on.
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let pin = Pin::new(vec![0; 32]).unwrap();
    let mut c = join(
        SocketAddr::from((Ipv4Addr::LOCALHOST, port)),
        pin,
        CODE,
        "valid",
    );
    assert!(matches!(
        c.next().await,
        ClientEvent::Gone(Disconnect::Unreachable { .. })
    ));
}

#[tokio::test]
async fn host_refusal_closes_the_connection() {
    let mut host = host().await;
    let mut c = join(host.addr(), host.pin(), CODE, "valid");
    let HostEvent::Join(req) = host.next().await else {
        panic!()
    };
    host.handle
        .resolve(&req.conn_id, JoinDecision::Refuse(RefusalReason::Blocked));
    assert_eq!(
        c.next_after_connect().await,
        ClientEvent::Msg(HostMsg::Refused {
            reason: RefusalReason::Blocked
        })
    );
    assert_eq!(c.next().await, ClientEvent::Gone(Disconnect::Closed));
    assert!(matches!(host.next().await, HostEvent::Left(id) if id == req.conn_id));
}

#[tokio::test]
async fn kick_role_change_and_leave() {
    let mut host = host().await;
    let (mut c, conn_id) = joined(&mut host).await;

    host.handle.set_role(&conn_id, "viewer");
    assert_eq!(
        c.next().await,
        ClientEvent::Msg(HostMsg::Role {
            role: "viewer".into()
        })
    );

    host.handle.kick(&conn_id, "excluded-for-service");
    assert_eq!(
        c.next().await,
        ClientEvent::Msg(HostMsg::Kicked {
            reason: "excluded-for-service".into()
        })
    );
    assert_eq!(c.next().await, ClientEvent::Gone(Disconnect::Closed));
    assert!(matches!(host.next().await, HostEvent::Left(id) if id == conn_id));
    assert!(host.handle.peers().is_empty());

    let (c2, conn2) = joined(&mut host).await;
    c2.handle.leave();
    assert!(matches!(host.next().await, HostEvent::Left(id) if id == conn2));
}

#[tokio::test]
async fn stopping_the_host_tells_everyone() {
    let mut host = host().await;
    let (mut c, _) = joined(&mut host).await;
    host.handle.stop();
    assert_eq!(
        c.next().await,
        ClientEvent::Msg(HostMsg::Kicked {
            reason: "host-stopped".into()
        })
    );
    assert_eq!(c.next().await, ClientEvent::Gone(Disconnect::Closed));
}

#[tokio::test]
async fn changed_join_code_applies_to_new_joins() {
    let mut host = host().await;
    host.handle.set_join_code("654321");
    let mut old = join(host.addr(), host.pin(), CODE, "valid");
    assert_eq!(
        old.next_after_connect().await,
        ClientEvent::Msg(HostMsg::Refused {
            reason: RefusalReason::WrongCode
        })
    );
    let _new = join(host.addr(), host.pin(), "654321", "valid");
    assert!(matches!(host.next().await, HostEvent::Join(_)));
}

#[tokio::test]
async fn admin_state_goes_to_one_peer_and_actions_come_back() {
    let mut host = host().await;
    let (mut c, conn_id) = joined(&mut host).await;

    assert!(host
        .handle
        .send_admin(&conn_id, json!({"approvals": ["x"]})));
    assert_eq!(
        c.next().await,
        ClientEvent::Msg(HostMsg::Admin {
            payload: json!({"approvals": ["x"]})
        })
    );
    assert!(!host.handle.send_admin("no-such-conn", json!(null)));

    c.handle
        .send_admin(json!({"type": "approve", "connId": "other"}));
    match host.next().await {
        HostEvent::Action(from, device, action) => {
            assert_eq!(from, conn_id);
            assert_eq!(device, "device-1");
            assert_eq!(action, json!({"type": "approve", "connId": "other"}));
        }
        other => panic!("expected an action, got {other:?}"),
    }
}

#[tokio::test]
async fn peers_not_yet_accepted_can_neither_act_nor_receive_admin_state() {
    let mut host = host().await;
    let mut c = join(host.addr(), host.pin(), CODE, "valid");
    let HostEvent::Join(req) = host.next().await else {
        panic!()
    };
    host.handle.resolve(&req.conn_id, JoinDecision::Pending);
    assert_eq!(
        c.next_after_connect().await,
        ClientEvent::Msg(HostMsg::Pending)
    );

    assert!(!host.handle.send_admin(&req.conn_id, json!({})));
    c.handle.send_admin(json!({"type": "setRole"}));
    assert!(timeout(Duration::from_millis(300), host.events.recv())
        .await
        .is_err());
}
