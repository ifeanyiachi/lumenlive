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
use crate::ratelimit::MESSAGE_BURST;
use crate::server::{
    start_host, HostConfig, HostEvents, HostHandle, JoinDecision, JoinRequest, LicenceInfo,
    PeerMessageKind, PeerStatus, DEFAULT_MAX_PEERS,
};
use crate::tls::{HostIdentity, Pin};
use crate::transfer::{Accepted, FileEvent, FileMsg, Transfers};

const CODE: &str = "123456";
const WAIT: Duration = Duration::from_secs(5);

#[derive(Debug)]
enum HostEvent {
    Join(JoinRequest),
    Left(String),
    Action(String, String, serde_json::Value),
    Message(String, PeerMessageKind, serde_json::Value),
    File(String, FileEvent),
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
    fn peer_message(
        &self,
        conn_id: &str,
        _device_id: &str,
        kind: PeerMessageKind,
        payload: serde_json::Value,
    ) {
        let _ = self
            .0
            .send(HostEvent::Message(conn_id.to_string(), kind, payload));
    }
    fn file_event(&self, conn_id: &str, event: FileEvent) {
        let _ = self.0.send(HostEvent::File(conn_id.to_string(), event));
    }
}

#[derive(Debug, PartialEq)]
enum ClientEvent {
    Connected(String),
    Msg(HostMsg),
    Gone(Disconnect),
    File(FileEvent),
}

struct ClientTap(mpsc::UnboundedSender<ClientEvent>);

impl ClientEvents for ClientTap {
    fn connected(&self, fingerprint_hex: String, _addr: SocketAddr) {
        let _ = self.0.send(ClientEvent::Connected(fingerprint_hex));
    }
    fn message(&self, msg: HostMsg) {
        let _ = self.0.send(ClientEvent::Msg(msg));
    }
    fn disconnected(&self, reason: Disconnect) {
        let _ = self.0.send(ClientEvent::Gone(reason));
    }
    fn file_event(&self, event: FileEvent) {
        let _ = self.0.send(ClientEvent::File(event));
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
    transfers: Arc<Transfers>,
}

fn temp_dir(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("lumenlive-e2e-{name}-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

async fn host() -> Host {
    let identity = HostIdentity::generate().unwrap();
    let transfers = Arc::new(Transfers::new(temp_dir("host")));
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
            transfers: transfers.clone(),
        },
        Arc::new(HostTap(tx)),
    )
    .await
    .unwrap();
    Host {
        handle,
        identity,
        events,
        transfers,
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
    transfers: Arc<Transfers>,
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
    let transfers = Arc::new(Transfers::new(temp_dir("client")));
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
        transfers.clone(),
    );
    Client {
        handle,
        events,
        transfers,
    }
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

/// Join `host` with `pin` and the join code, accept, and expect a welcome.
async fn welcomed_with(host: &mut Host, pin: Pin) {
    let mut c = join(host.addr(), pin, CODE, "valid");
    let HostEvent::Join(req) = host.next().await else {
        panic!("expected a join request")
    };
    host.handle.resolve(
        &req.conn_id,
        JoinDecision::Accept {
            role: "editor".into(),
        },
    );
    assert!(matches!(
        c.next_after_connect().await,
        ClientEvent::Msg(HostMsg::Welcome { .. })
    ));
}

/// The two ways a volunteer reaches a host — a connect code typed in, or a
/// session picked from the network list — each work on their own with the
/// join code; neither needs the other.
#[tokio::test]
async fn a_connect_code_or_a_discovered_session_each_join_on_their_own() {
    // Connect code: the 10-byte fingerprint prefix packed in the code the
    // host shows, as `collab_join` decodes it for `JoinTarget::Code`.
    let mut by_code = host().await;
    let SocketAddr::V4(v4) = by_code.addr() else {
        unreachable!()
    };
    let target =
        crate::code::decode(&crate::code::encode(v4, &by_code.identity.fingerprint())).unwrap();
    assert_eq!(SocketAddr::V4(target.addr), by_code.addr());
    welcomed_with(&mut by_code, target.pin).await;

    // Session list: the full hex fingerprint from the mDNS record, as
    // `collab_join` parses it for `JoinTarget::Discovered`.
    let mut by_list = host().await;
    let pin = Pin::from_hex(&by_list.identity.fingerprint_hex()).unwrap();
    welcomed_with(&mut by_list, pin).await;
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

#[tokio::test]
async fn edits_and_presence_are_relayed_and_results_go_to_one_peer() {
    let mut host = host().await;
    let (mut c, conn_id) = joined(&mut host).await;

    c.handle.send_op(json!({"seq": 1}));
    match host.next().await {
        HostEvent::Message(from, PeerMessageKind::Op, payload) => {
            assert_eq!(from, conn_id);
            assert_eq!(payload, json!({"seq": 1}));
        }
        other => panic!("expected an op, got {other:?}"),
    }
    c.handle.send_presence(json!({"editingItemId": "a"}));
    assert!(matches!(
        host.next().await,
        HostEvent::Message(_, PeerMessageKind::Presence, _)
    ));
    c.handle.send_live(json!({"ref": 1}));
    assert!(matches!(
        host.next().await,
        HostEvent::Message(_, PeerMessageKind::Live, _)
    ));
    c.handle.send_upload(json!({"name": "intro.mp4"}));
    assert!(matches!(
        host.next().await,
        HostEvent::Message(_, PeerMessageKind::Upload, _)
    ));
    c.handle.send_thumbs(json!({"rels": ["intro.mp4"]}));
    assert!(matches!(
        host.next().await,
        HostEvent::Message(_, PeerMessageKind::Thumbs, _)
    ));

    assert!(host
        .handle
        .send_op_result(&conn_id, json!({"type": "rejected", "seq": 1})));
    assert_eq!(
        c.next().await,
        ClientEvent::Msg(HostMsg::OpResult {
            payload: json!({"type": "rejected", "seq": 1})
        })
    );
    assert!(!host.handle.send_op_result("no-such-conn", json!(null)));
}

#[tokio::test]
async fn presence_is_cached_for_new_joiners() {
    let mut host = host().await;
    host.handle.publish_presence(json!({"locks": ["a"]}));
    let (mut c, _) = joined(&mut host).await;
    assert_eq!(
        c.next().await,
        ClientEvent::Msg(HostMsg::Presence {
            seq: 1,
            payload: json!({"locks": ["a"]})
        })
    );
    host.handle.publish_presence(json!({"locks": []}));
    assert_eq!(
        c.next().await,
        ClientEvent::Msg(HostMsg::Presence {
            seq: 2,
            payload: json!({"locks": []})
        })
    );
}

#[tokio::test]
async fn peers_not_yet_accepted_cannot_edit_or_get_results() {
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

    assert!(!host.handle.send_op_result(&req.conn_id, json!({})));
    c.handle.send_op(json!({"seq": 1}));
    c.handle.send_presence(json!({}));
    c.handle.send_live(json!({}));
    assert!(timeout(Duration::from_millis(300), host.events.recv())
        .await
        .is_err());
}

#[tokio::test]
async fn a_flood_of_edits_is_cut_off_at_the_message_budget() {
    let mut host = host().await;
    let (c, _) = joined(&mut host).await;
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let burst = MESSAGE_BURST as u64;
    let sent = burst * 3;
    for seq in 0..sent {
        c.handle.send_op(json!({ "seq": seq }));
    }
    let mut relayed = 0u64;
    while let Ok(Some(event)) = timeout(Duration::from_millis(300), host.events.recv()).await {
        if matches!(event, HostEvent::Message(_, PeerMessageKind::Op, _)) {
            relayed += 1;
        }
    }
    assert!(relayed >= burst, "the burst gets through ({relayed})");
    assert!(relayed < sent, "the flood is cut off ({relayed})");
}

#[tokio::test]
async fn media_moves_from_collaborator_to_host_and_back() {
    let mut host = host().await;
    let (mut c, conn_id) = joined(&mut host).await;
    let content: Vec<u8> = (0..(crate::transfer::CHUNK_BYTES * 2 + 99))
        .map(|i| (i % 241) as u8)
        .collect();

    // Host asks the collaborator for a file it added.
    let src = temp_dir("media");
    let path = src.join("clip.mp4");
    std::fs::write(&path, &content).unwrap();
    assert!(host.handle.send_file(
        &conn_id,
        FileMsg::Request {
            transfer_id: "t1".into(),
            key: json!({"mediaAssetId": "m1"}),
        },
    ));
    let ClientEvent::File(FileEvent::Request { transfer_id, key }) = c.next().await else {
        panic!("expected a file request")
    };
    assert_eq!(key, json!({"mediaAssetId": "m1"}));
    // The collaborator's app resolves the key to its own file and serves it.
    let offer = c.transfers.serve(&transfer_id, &path).unwrap();
    c.handle.send_file(offer);
    let HostEvent::File(from, FileEvent::Offer { hash, size, .. }) = host.next().await else {
        panic!("expected an offer")
    };
    assert_eq!(from, conn_id);
    let Accepted::Pull(pull) = host.transfers.accept("t1", &hash, size, "mp4").unwrap() else {
        panic!()
    };
    host.handle.send_file(&conn_id, pull);
    let done = loop {
        match host.next().await {
            HostEvent::File(_, FileEvent::Progress { .. }) => {}
            HostEvent::File(_, event) => break event,
            other => panic!("unexpected {other:?}"),
        }
    };
    let FileEvent::Done { path: received, .. } = done else {
        panic!("expected done, got {done:?}")
    };
    assert_eq!(std::fs::read(&received).unwrap(), content);

    // And the other way: the collaborator pulls the same file from the host.
    c.handle.send_file(FileMsg::Request {
        transfer_id: "t2".into(),
        key: json!({"mediaAssetId": "m1"}),
    });
    let HostEvent::File(_, FileEvent::Request { transfer_id, .. }) = host.next().await else {
        panic!("expected a request")
    };
    let offer = host
        .transfers
        .serve(&transfer_id, std::path::Path::new(&received))
        .unwrap();
    host.handle.send_file(&conn_id, offer);
    let ClientEvent::File(FileEvent::Offer { hash, size, .. }) = c.next().await else {
        panic!("expected an offer")
    };
    let Accepted::Pull(pull) = c.transfers.accept("t2", &hash, size, "mp4").unwrap() else {
        panic!()
    };
    c.handle.send_file(pull);
    let done = loop {
        match c.next().await {
            ClientEvent::File(FileEvent::Progress { .. }) => {}
            ClientEvent::File(event) => break event,
            other => panic!("unexpected {other:?}"),
        }
    };
    let FileEvent::Done { path, .. } = done else {
        panic!("expected done, got {done:?}")
    };
    assert_eq!(std::fs::read(path).unwrap(), content);
}

#[tokio::test]
async fn pending_peers_get_no_files() {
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
    assert!(!host.handle.send_file(
        &req.conn_id,
        FileMsg::Request {
            transfer_id: "t".into(),
            key: json!(null),
        },
    ));
    c.handle.send_file(FileMsg::Request {
        transfer_id: "t".into(),
        key: json!(null),
    });
    assert!(timeout(Duration::from_millis(300), host.events.recv())
        .await
        .is_err());
}

#[tokio::test]
async fn resources_and_catalog_are_cached_for_new_joiners() {
    let mut host = host().await;
    host.handle.publish_resources(json!({"songs": ["s"]}));
    host.handle.publish_catalog(json!({"files": ["f"]}));
    let (mut c, _) = joined(&mut host).await;
    assert_eq!(
        c.next().await,
        ClientEvent::Msg(HostMsg::Resources {
            seq: 1,
            payload: json!({"songs": ["s"]})
        })
    );
    assert_eq!(
        c.next().await,
        ClientEvent::Msg(HostMsg::Catalog {
            seq: 2,
            payload: json!({"files": ["f"]})
        })
    );
}
