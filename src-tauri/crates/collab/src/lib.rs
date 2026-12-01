//! LAN collaboration transport: several licensed `LumenLive` machines running
//! one service together. One machine hosts; the others join it.
//!
//! This crate is the secure relay — TLS with certificate pinning, the join
//! gate (protocol version, rate-limited join code, licence signature), mDNS
//! discovery, and fan-out of what the host app publishes. The host *app*
//! stays the authority for the schedule and the collaboration policy.

pub mod client;
pub mod code;
pub mod discovery;
pub mod error;
pub mod net;
pub mod protocol;
pub mod ratelimit;
pub mod server;
pub mod tls;
pub mod transfer;

#[cfg(test)]
mod e2e_tests;

pub use error::CollabError;

/// WebSocket limits shared by host and client.
pub(crate) fn ws_config() -> tokio_tungstenite::tungstenite::protocol::WebSocketConfig {
    tokio_tungstenite::tungstenite::protocol::WebSocketConfig::default()
        .max_message_size(Some(protocol::MAX_MESSAGE_BYTES))
        .max_frame_size(Some(protocol::MAX_MESSAGE_BYTES))
}
