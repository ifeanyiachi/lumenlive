//! Connect codes: everything a joiner needs to reach and trust a host when
//! network discovery doesn't work, in one string a volunteer can type.
//!
//! Layout (17 bytes): IPv4 (4) · port (2, big-endian) · certificate
//! fingerprint prefix (10) · checksum (1, first byte of SHA-256 over the rest).
//! Base32 without padding gives 28 characters, shown in groups of four.
//!
//! The checksum turns typos into a clear "check the code" error instead of a
//! certificate mismatch. Decoding forgives case, separators, and the digits
//! people type for look-alike letters (0/O, 1/I, 8/B).

use std::net::{Ipv4Addr, SocketAddrV4};

use sha2::{Digest, Sha256};

use crate::error::CollabError;
use crate::tls::{Pin, MIN_PIN_BYTES};

const PAYLOAD_LEN: usize = 4 + 2 + MIN_PIN_BYTES;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConnectTarget {
    pub addr: SocketAddrV4,
    pub pin: Pin,
}

fn checksum(payload: &[u8]) -> u8 {
    Sha256::digest(payload)[0]
}

pub fn encode(addr: SocketAddrV4, fingerprint: &[u8; 32]) -> String {
    let mut bytes = Vec::with_capacity(PAYLOAD_LEN + 1);
    bytes.extend_from_slice(&addr.ip().octets());
    bytes.extend_from_slice(&addr.port().to_be_bytes());
    bytes.extend_from_slice(&fingerprint[..MIN_PIN_BYTES]);
    bytes.push(checksum(&bytes));
    let raw = data_encoding::BASE32_NOPAD.encode(&bytes);
    raw.as_bytes()
        .chunks(4)
        .map(|c| std::str::from_utf8(c).unwrap_or_default())
        .collect::<Vec<_>>()
        .join("-")
}

pub fn decode(code: &str) -> Result<ConnectTarget, CollabError> {
    let cleaned: String = code
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| match c.to_ascii_uppercase() {
            '0' => 'O',
            '1' => 'I',
            '8' => 'B',
            other => other,
        })
        .collect();
    let bytes = data_encoding::BASE32_NOPAD
        .decode(cleaned.as_bytes())
        .map_err(|_| CollabError::InvalidConnectCode)?;
    if bytes.len() != PAYLOAD_LEN + 1 || checksum(&bytes[..PAYLOAD_LEN]) != bytes[PAYLOAD_LEN] {
        return Err(CollabError::InvalidConnectCode);
    }
    let ip = Ipv4Addr::new(bytes[0], bytes[1], bytes[2], bytes[3]);
    let port = u16::from_be_bytes([bytes[4], bytes[5]]);
    if port == 0 {
        return Err(CollabError::InvalidConnectCode);
    }
    Ok(ConnectTarget {
        addr: SocketAddrV4::new(ip, port),
        pin: Pin::new(bytes[6..PAYLOAD_LEN].to_vec())?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fp() -> [u8; 32] {
        let mut f = [0u8; 32];
        for (i, b) in f.iter_mut().enumerate() {
            *b = (i as u8).wrapping_mul(37).wrapping_add(11);
        }
        f
    }

    #[test]
    fn round_trips() {
        let addr = SocketAddrV4::new(Ipv4Addr::new(192, 168, 1, 42), 47_100);
        let code = encode(addr, &fp());
        assert_eq!(code.len(), 28 + 6, "seven groups of four: {code}");
        let target = decode(&code).unwrap();
        assert_eq!(target.addr, addr);
        assert!(target.pin.matches(&fp()));
    }

    #[test]
    fn forgives_case_separators_and_lookalikes() {
        let addr = SocketAddrV4::new(Ipv4Addr::new(10, 0, 0, 5), 4000);
        let code = encode(addr, &fp());
        let messy = code
            .to_lowercase()
            .replace('-', " ")
            .replace('o', "0")
            .replace('i', "1");
        assert_eq!(decode(&messy).unwrap().addr, addr);
    }

    #[test]
    fn rejects_typos_and_junk() {
        let code = encode(SocketAddrV4::new(Ipv4Addr::new(10, 0, 0, 5), 4000), &fp());
        // Change one character to a different valid base32 letter.
        let mut chars: Vec<char> = code.chars().collect();
        chars[2] = if chars[2] == 'A' { 'B' } else { 'A' };
        let typo: String = chars.into_iter().collect();
        assert!(decode(&typo).is_err());
        assert!(decode("").is_err());
        assert!(decode("hello world").is_err());
        assert!(decode(&code[..code.len() - 4]).is_err());
    }
}
