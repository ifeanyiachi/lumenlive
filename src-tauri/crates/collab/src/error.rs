use thiserror::Error;

#[derive(Debug, Error)]
pub enum CollabError {
    #[error("TLS error: {0}")]
    Tls(String),
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("Invalid certificate fingerprint")]
    InvalidPin,
    #[error("Invalid connect code")]
    InvalidConnectCode,
    #[error("Could not bind port {port}: {message}")]
    Bind { port: u16, message: String },
    #[error("Could not reach the host: {0}")]
    Connect(String),
    #[error("Network discovery error: {0}")]
    Discovery(String),
    #[error("{0}")]
    Other(String),
}
