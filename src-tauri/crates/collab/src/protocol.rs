//! The collaboration wire protocol: JSON text frames over a TLS WebSocket.
//!
//! The Rust side only understands the envelope. Schedule snapshots and live
//! state are opaque JSON produced and consumed by the frontend (which owns the
//! schedule model), so this crate never has to mirror the TypeScript types.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Bumped on any incompatible change. A host refuses a joiner speaking a
/// different version with [`RefusalReason::Protocol`], so the user sees
/// "update `LumenLive`" instead of a confusing failure later.
pub const PROTOCOL_VERSION: u32 = 1;

/// Largest frame either side accepts. Schedules carry cached scripture text and
/// slide data, so this is generous, but bounded so a peer can't exhaust memory.
pub const MAX_MESSAGE_BYTES: usize = 8 * 1024 * 1024;

/// Collaborator → host.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ClientMsg {
    /// First message on every connection.
    Hello {
        protocol_version: u32,
        /// The joiner's licence machine id.
        device_id: String,
        device_name: String,
        user_name: Option<String>,
        /// The joiner's signed licence token, verified by the host offline.
        licence_token: String,
        join_code: String,
    },
    Pong {
        nonce: u64,
    },
    /// Leaving on purpose (as opposed to a dropped connection).
    Bye,
    /// A co-host managing the session (approve a join, change a device...).
    /// Opaque to Rust: the host app checks the sender's role and the action.
    Admin {
        action: Value,
    },
}

/// Host → collaborator.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum HostMsg {
    /// Accepted. Followed immediately by the latest snapshot and live state.
    Welcome {
        host_id: String,
        session_name: String,
        role: String,
    },
    /// Valid credentials; waiting for the host to approve this new device.
    Pending,
    Refused {
        reason: RefusalReason,
    },
    /// The shared schedule. `seq` increases with every snapshot/live update.
    Snapshot {
        seq: u64,
        payload: Value,
    },
    /// What's on screen right now.
    Live {
        seq: u64,
        payload: Value,
    },
    /// The host changed this device's role.
    Role {
        role: String,
    },
    Ping {
        nonce: u64,
    },
    /// Removed by the host (blocked, removed for this service, host stopped).
    Kicked {
        reason: String,
    },
    /// Co-hosts only: pending approvals and devices, for managing the session.
    /// `null` clears it (the device is no longer a co-host).
    Admin {
        payload: Value,
    },
}

/// Why a join was refused. Serialized as kebab-case strings that match the
/// frontend's `JoinRefusal` values where they overlap.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum RefusalReason {
    /// Different protocol version: one side needs updating.
    Protocol,
    WrongCode,
    /// Too many wrong codes from this address; try again later.
    RateLimited,
    NoLicence,
    NoCollaborationFeature,
    DifferentTeam,
    Blocked,
    ExcludedForService,
    /// The host declined the approval request (or it timed out).
    Declined,
    /// The host has too many open connections.
    Full,
}

impl RefusalReason {
    /// Parse the frontend's refusal strings (the same kebab-case names).
    pub fn from_str_lossy(s: &str) -> Self {
        serde_json::from_value(Value::String(s.to_string())).unwrap_or(Self::Declined)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn hello_uses_camel_case_tagged_json() {
        let msg = ClientMsg::Hello {
            protocol_version: 1,
            device_id: "mid".into(),
            device_name: "Laptop".into(),
            user_name: None,
            licence_token: "tok".into(),
            join_code: "123456".into(),
        };
        assert_eq!(
            serde_json::to_value(&msg).unwrap(),
            json!({
                "type": "hello",
                "protocolVersion": 1,
                "deviceId": "mid",
                "deviceName": "Laptop",
                "userName": null,
                "licenceToken": "tok",
                "joinCode": "123456",
            })
        );
    }

    #[test]
    fn host_messages_round_trip() {
        let msgs = vec![
            HostMsg::Welcome {
                host_id: "h".into(),
                session_name: "Main".into(),
                role: "operator".into(),
            },
            HostMsg::Pending,
            HostMsg::Refused {
                reason: RefusalReason::WrongCode,
            },
            HostMsg::Snapshot {
                seq: 3,
                payload: json!({"schedule": null}),
            },
            HostMsg::Live {
                seq: 4,
                payload: json!({"itemId": "x"}),
            },
            HostMsg::Role {
                role: "viewer".into(),
            },
            HostMsg::Ping { nonce: 9 },
            HostMsg::Kicked {
                reason: "blocked".into(),
            },
            HostMsg::Admin {
                payload: json!({"approvals": []}),
            },
        ];
        for msg in msgs {
            let text = serde_json::to_string(&msg).unwrap();
            assert_eq!(serde_json::from_str::<HostMsg>(&text).unwrap(), msg);
        }
    }

    #[test]
    fn refusal_reasons_are_kebab_case_and_parse_back() {
        assert_eq!(
            serde_json::to_value(RefusalReason::ExcludedForService).unwrap(),
            json!("excluded-for-service")
        );
        assert_eq!(
            RefusalReason::from_str_lossy("no-collaboration-feature"),
            RefusalReason::NoCollaborationFeature
        );
        assert_eq!(
            RefusalReason::from_str_lossy("nonsense"),
            RefusalReason::Declined
        );
    }
}
