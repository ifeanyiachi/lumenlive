//! Join-code brute-force protection, per remote IP.
//!
//! A six-digit code is only safe if guessing is slow. After
//! [`MAX_FAILURES`] wrong codes within [`WINDOW`], that address is locked out
//! for [`LOCKOUT`]. A correct code clears the address's record.

use std::collections::HashMap;
use std::net::IpAddr;
use std::time::{Duration, Instant};

pub const MAX_FAILURES: u32 = 5;
// `Duration::from_mins` would need Rust 1.91; the app declares 1.77.
#[allow(clippy::duration_suboptimal_units)]
pub const WINDOW: Duration = Duration::from_secs(10 * 60);
#[allow(clippy::duration_suboptimal_units)]
pub const LOCKOUT: Duration = Duration::from_secs(5 * 60);

#[derive(Debug, Clone, Copy)]
struct Entry {
    failures: u32,
    first_failure: Instant,
    locked_until: Option<Instant>,
}

#[derive(Debug, Default)]
pub struct RateLimiter {
    entries: HashMap<IpAddr, Entry>,
}

impl RateLimiter {
    pub fn is_locked(&mut self, ip: IpAddr, now: Instant) -> bool {
        match self.entries.get(&ip).and_then(|e| e.locked_until) {
            Some(until) if now < until => true,
            Some(_) => {
                // Lockout served: start over.
                self.entries.remove(&ip);
                false
            }
            None => false,
        }
    }

    pub fn record_failure(&mut self, ip: IpAddr, now: Instant) {
        let entry = self.entries.entry(ip).or_insert(Entry {
            failures: 0,
            first_failure: now,
            locked_until: None,
        });
        if now.duration_since(entry.first_failure) > WINDOW {
            *entry = Entry {
                failures: 0,
                first_failure: now,
                locked_until: None,
            };
        }
        entry.failures += 1;
        if entry.failures >= MAX_FAILURES {
            entry.locked_until = Some(now + LOCKOUT);
        }
    }

    pub fn record_success(&mut self, ip: IpAddr) {
        self.entries.remove(&ip);
    }
}

/// Compare join codes without an early exit, so response timing doesn't
/// reveal how many leading digits were right.
pub fn codes_match(presented: &str, expected: &str) -> bool {
    let (a, b) = (presented.as_bytes(), expected.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::Ipv4Addr;

    const IP: IpAddr = IpAddr::V4(Ipv4Addr::new(192, 168, 1, 9));
    const OTHER: IpAddr = IpAddr::V4(Ipv4Addr::new(192, 168, 1, 10));

    #[test]
    fn locks_after_max_failures_then_releases() {
        let mut rl = RateLimiter::default();
        let t0 = Instant::now();
        for i in 0..MAX_FAILURES {
            assert!(!rl.is_locked(IP, t0), "attempt {i}");
            rl.record_failure(IP, t0);
        }
        assert!(rl.is_locked(IP, t0));
        assert!(!rl.is_locked(OTHER, t0), "other addresses unaffected");
        assert!(rl.is_locked(
            IP,
            (t0 + LOCKOUT).checked_sub(Duration::from_secs(1)).unwrap()
        ));
        assert!(!rl.is_locked(IP, t0 + LOCKOUT));
    }

    #[test]
    fn old_failures_expire_and_success_clears() {
        let mut rl = RateLimiter::default();
        let t0 = Instant::now();
        for _ in 0..MAX_FAILURES - 1 {
            rl.record_failure(IP, t0);
        }
        rl.record_failure(IP, t0 + WINDOW + Duration::from_secs(1));
        assert!(!rl.is_locked(IP, t0 + WINDOW + Duration::from_secs(1)));

        for _ in 0..MAX_FAILURES - 1 {
            rl.record_failure(OTHER, t0);
        }
        rl.record_success(OTHER);
        rl.record_failure(OTHER, t0);
        assert!(!rl.is_locked(OTHER, t0));
    }

    #[test]
    fn compares_codes() {
        assert!(codes_match("123456", "123456"));
        assert!(!codes_match("123457", "123456"));
        assert!(!codes_match("12345", "123456"));
        assert!(!codes_match("", "123456"));
    }
}
