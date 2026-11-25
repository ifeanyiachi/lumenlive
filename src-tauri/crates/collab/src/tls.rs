//! TLS for collaboration: a self-signed host identity, pinned by joiners.
//!
//! There is no CA on a church LAN, so trust comes from the certificate's
//! SHA-256 fingerprint instead. The host generates a key + certificate once and
//! keeps them; joiners learn the fingerprint out of band (the connect code, or
//! the mDNS record / team registry) and refuse any other certificate.
//!
//! The pinned verifier still checks the handshake signatures against the
//! pinned certificate's key. Skipping that would let anyone who has seen the
//! (public) certificate impersonate the host.

use std::path::Path;
use std::sync::Arc;

use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{CryptoProvider, WebPkiSupportedAlgorithms};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer, ServerName, UnixTime};
use rustls::{ClientConfig, DigitallySignedStruct, ServerConfig, SignatureScheme};
use sha2::{Digest, Sha256};

use crate::error::CollabError;

const CERT_FILE: &str = "collab-cert.der";
const KEY_FILE: &str = "collab-key.der";

/// Shortest fingerprint prefix a joiner may pin (80 bits). The connect code
/// carries this much; mDNS and the registry carry the full 32 bytes.
pub const MIN_PIN_BYTES: usize = 10;

/// The DNS name the host certificate is issued for. Joiners connect by IP, and
/// the pinned verifier ignores the name, but rustls needs one for SNI.
pub const SERVER_NAME: &str = "lumenlive.local";

fn provider() -> Arc<CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

/// The host's TLS identity.
pub struct HostIdentity {
    cert: CertificateDer<'static>,
    key: PrivatePkcs8KeyDer<'static>,
}

impl Clone for HostIdentity {
    fn clone(&self) -> Self {
        Self {
            cert: self.cert.clone(),
            key: self.key.clone_key(),
        }
    }
}

impl std::fmt::Debug for HostIdentity {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // Never print the private key.
        f.debug_struct("HostIdentity")
            .field("fingerprint", &self.fingerprint_hex())
            .finish_non_exhaustive()
    }
}

impl HostIdentity {
    /// Generate a fresh ECDSA P-256 key and self-signed certificate.
    pub fn generate() -> Result<Self, CollabError> {
        let key = rcgen::KeyPair::generate().map_err(|e| CollabError::Tls(e.to_string()))?;
        let params = rcgen::CertificateParams::new(vec![SERVER_NAME.to_string()])
            .map_err(|e| CollabError::Tls(e.to_string()))?;
        let cert = params
            .self_signed(&key)
            .map_err(|e| CollabError::Tls(e.to_string()))?;
        Ok(Self {
            cert: cert.der().clone(),
            key: PrivatePkcs8KeyDer::from(key.serialize_der()),
        })
    }

    /// Load the identity stored in `dir`, or create and store a new one.
    pub fn load_or_create(dir: &Path) -> Result<Self, CollabError> {
        let cert_path = dir.join(CERT_FILE);
        let key_path = dir.join(KEY_FILE);
        if let (Ok(cert), Ok(key)) = (std::fs::read(&cert_path), std::fs::read(&key_path)) {
            let identity = Self {
                cert: CertificateDer::from(cert),
                key: PrivatePkcs8KeyDer::from(key),
            };
            // A damaged pair is replaced rather than failing hosting forever.
            if identity.server_config().is_ok() {
                return Ok(identity);
            }
            log::warn!("[collab] stored TLS identity is invalid; generating a new one");
        }
        Self::regenerate(dir)
    }

    /// Replace the stored identity. Every joiner must re-pin afterwards.
    pub fn regenerate(dir: &Path) -> Result<Self, CollabError> {
        let identity = Self::generate()?;
        std::fs::create_dir_all(dir)?;
        std::fs::write(dir.join(CERT_FILE), identity.cert.as_ref())?;
        std::fs::write(dir.join(KEY_FILE), identity.key.secret_pkcs8_der())?;
        Ok(identity)
    }

    pub fn fingerprint(&self) -> [u8; 32] {
        fingerprint_of(&self.cert)
    }

    pub fn fingerprint_hex(&self) -> String {
        data_encoding::HEXLOWER.encode(&self.fingerprint())
    }

    pub fn server_config(&self) -> Result<Arc<ServerConfig>, CollabError> {
        let config = ServerConfig::builder_with_provider(provider())
            .with_safe_default_protocol_versions()
            .map_err(|e| CollabError::Tls(e.to_string()))?
            .with_no_client_auth()
            .with_single_cert(
                vec![self.cert.clone()],
                PrivateKeyDer::Pkcs8(self.key.clone_key()),
            )
            .map_err(|e| CollabError::Tls(e.to_string()))?;
        Ok(Arc::new(config))
    }
}

pub fn fingerprint_of(cert: &CertificateDer<'_>) -> [u8; 32] {
    Sha256::digest(cert.as_ref()).into()
}

/// A fingerprint (or prefix of one) the joiner expects.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pin(Vec<u8>);

impl Pin {
    pub fn new(bytes: Vec<u8>) -> Result<Self, CollabError> {
        if bytes.len() < MIN_PIN_BYTES || bytes.len() > 32 {
            return Err(CollabError::InvalidPin);
        }
        Ok(Self(bytes))
    }

    pub fn from_hex(hex: &str) -> Result<Self, CollabError> {
        let bytes = data_encoding::HEXLOWER_PERMISSIVE
            .decode(hex.trim().as_bytes())
            .map_err(|_| CollabError::InvalidPin)?;
        Self::new(bytes)
    }

    pub fn matches(&self, fingerprint: &[u8; 32]) -> bool {
        // Not secret, so a plain comparison is fine.
        fingerprint.starts_with(&self.0)
    }
}

/// Client config that accepts exactly one server certificate: the pinned one.
pub fn pinned_client_config(pin: Pin) -> Result<Arc<ClientConfig>, CollabError> {
    let provider = provider();
    let verifier = Arc::new(PinnedVerifier {
        pin,
        algorithms: provider.signature_verification_algorithms,
    });
    let config = ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| CollabError::Tls(e.to_string()))?
        .dangerous()
        .with_custom_certificate_verifier(verifier)
        .with_no_client_auth();
    Ok(Arc::new(config))
}

#[derive(Debug)]
struct PinnedVerifier {
    pin: Pin,
    algorithms: WebPkiSupportedAlgorithms,
}

impl ServerCertVerifier for PinnedVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        if self.pin.matches(&fingerprint_of(end_entity)) {
            Ok(ServerCertVerified::assertion())
        } else {
            Err(rustls::Error::InvalidCertificate(
                rustls::CertificateError::ApplicationVerificationFailure,
            ))
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(message, cert, dss, &self.algorithms)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(message, cert, dss, &self.algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.algorithms.supported_schemes()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identity_persists_and_regenerates() {
        let dir = std::env::temp_dir().join(format!("collab-tls-{}", uuid::Uuid::new_v4()));
        let first = HostIdentity::load_or_create(&dir).unwrap();
        let again = HostIdentity::load_or_create(&dir).unwrap();
        assert_eq!(first.fingerprint(), again.fingerprint());

        let fresh = HostIdentity::regenerate(&dir).unwrap();
        assert_ne!(first.fingerprint(), fresh.fingerprint());
        assert_eq!(
            HostIdentity::load_or_create(&dir).unwrap().fingerprint(),
            fresh.fingerprint()
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn damaged_identity_is_replaced() {
        let dir = std::env::temp_dir().join(format!("collab-tls-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(CERT_FILE), b"junk").unwrap();
        std::fs::write(dir.join(KEY_FILE), b"junk").unwrap();
        let identity = HostIdentity::load_or_create(&dir).unwrap();
        assert!(identity.server_config().is_ok());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn pins_need_at_least_80_bits() {
        assert!(Pin::new(vec![0; MIN_PIN_BYTES - 1]).is_err());
        assert!(Pin::new(vec![0; 33]).is_err());
        assert!(Pin::new(vec![0; MIN_PIN_BYTES]).is_ok());
        assert!(Pin::from_hex("zz").is_err());
    }

    #[test]
    fn pin_matches_full_and_prefix() {
        let identity = HostIdentity::generate().unwrap();
        let fp = identity.fingerprint();
        assert!(Pin::new(fp.to_vec()).unwrap().matches(&fp));
        assert!(Pin::new(fp[..MIN_PIN_BYTES].to_vec()).unwrap().matches(&fp));
        assert!(Pin::from_hex(&identity.fingerprint_hex())
            .unwrap()
            .matches(&fp));
        let other = HostIdentity::generate().unwrap().fingerprint();
        assert!(!Pin::new(fp.to_vec()).unwrap().matches(&other));
    }
}
