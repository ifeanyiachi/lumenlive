//! Join-code brute-force protection, per remote IP, and a message budget per
//! connection.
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

/// How many edit/presence messages a peer may send in one burst, and how
/// fast that allowance refills. People editing a schedule send a few per
/// second at most (gestures are coalesced client-side); this only stops a
/// broken or hostile client from flooding the host app.
pub const MESSAGE_BURST: f64 = 60.0;
pub const MESSAGES_PER_SECOND: f64 = 20.0;

/// File-transfer pulls: each asks for one chunk (256 KiB), so this caps what
/// one peer can make the host read from disk at ~50 MiB/s.
pub const PULL_BURST: f64 = 200.0;
pub const PULLS_PER_SECOND: f64 = 200.0;

/// A token bucket for one connection's messages of one kind.
#[derive(Debug, Clone, Copy)]
pub struct MessageBudget {
    tokens: f64,
    last: Instant,
    burst: f64,
    rate: f64,
}

impl MessageBudget {
    /// The budget for edits and presence.
    pub fn new(now: Instant) -> Self {
        Self::with_rate(now, MESSAGE_BURST, MESSAGES_PER_SECOND)
    }

    pub fn with_rate(now: Instant, burst: f64, rate: f64) -> Self {
        Self {
            tokens: burst,
            last: now,
            burst,
            rate,
        }
    }

    /// Spend one message; `false` means drop it.
    pub fn take(&mut self, now: Instant) -> bool {
        let elapsed = now.saturating_duration_since(self.last).as_secs_f64();
        self.last = now;
        self.tokens = (self.tokens + elapsed * self.rate).min(self.burst);
        if self.tokens >= 1.0 {
            self.tokens -= 1.0;
            true
        } else {
            false
        }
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
    fn message_budget_allows_a_burst_then_refills() {
        let t0 = Instant::now();
        let mut budget = MessageBudget::new(t0);
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let burst = MESSAGE_BURST as usize;
        for i in 0..burst {
            assert!(budget.take(t0), "message {i}");
        }
        assert!(!budget.take(t0), "burst spent");
        // A quarter second refills five messages at 20/s.
        let later = t0 + Duration::from_millis(250);
        for _ in 0..5 {
            assert!(budget.take(later));
        }
        assert!(!budget.take(later));
        // Never refills beyond the burst.
        let much_later = t0 + Duration::from_secs(3600);
        for _ in 0..burst {
            assert!(budget.take(much_later));
        }
        assert!(!budget.take(much_later));
    }

    #[test]
    fn compares_codes() {
        assert!(codes_match("123456", "123456"));
        assert!(!codes_match("123457", "123456"));
        assert!(!codes_match("12345", "123456"));
        assert!(!codes_match("", "123456"));
    }
}
