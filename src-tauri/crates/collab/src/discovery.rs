//! mDNS discovery: hosts announce `_lumenlive._tcp`, joiners list them.
//!
//! Discovery is a convenience, not a trust anchor. mDNS is unauthenticated, so
//! a record's fingerprint is only as trustworthy as the network; the connect
//! code (and later the team registry) is the strong path. Many church routers
//! filter multicast, which is why the connect code exists at all.

use std::collections::HashMap;
use std::net::Ipv4Addr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::Duration;

use mdns_sd::{ServiceDaemon, ServiceEvent, ServiceInfo};
use serde::Serialize;

use crate::error::CollabError;
use crate::net;
use crate::protocol::PROTOCOL_VERSION;

pub const SERVICE_TYPE: &str = "_lumenlive._tcp.local.";
/// TXT strings are limited to 255 bytes including the key.
const MAX_NAME_BYTES: usize = 150;

fn truncate_utf8(s: &str, max: usize) -> &str {
    if s.len() <= max {
        return s;
    }
    let mut end = max;
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

/// A host seen on the network.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredHost {
    pub host_id: String,
    pub session_name: String,
    pub addresses: Vec<Ipv4Addr>,
    pub port: u16,
    pub fingerprint: String,
    pub protocol_version: u32,
}

/// Build a [`DiscoveredHost`] from a resolved record; `None` if it isn't a
/// usable `LumenLive` host record.
pub fn host_from_record(
    port: u16,
    mut addresses: Vec<Ipv4Addr>,
    prop: impl Fn(&str) -> Option<String>,
) -> Option<DiscoveredHost> {
    let host_id = prop("id").filter(|v| !v.is_empty())?;
    let fingerprint = prop("fp").filter(|v| v.len() == 64)?;
    let protocol_version = prop("v")?.parse().ok()?;
    addresses.retain(|ip| !ip.is_loopback() && !ip.is_link_local());
    if addresses.is_empty() || port == 0 {
        return None;
    }
    addresses.sort();
    Some(DiscoveredHost {
        host_id,
        session_name: prop("name").unwrap_or_default(),
        addresses,
        port,
        fingerprint,
        protocol_version,
    })
}

/// A live mDNS announcement. Dropping it withdraws the record.
pub struct Advertisement {
    daemon: ServiceDaemon,
    fullname: String,
}

pub fn advertise(
    host_id: &str,
    session_name: &str,
    port: u16,
    fingerprint_hex: &str,
) -> Result<Advertisement, CollabError> {
    let daemon = ServiceDaemon::new().map_err(|e| CollabError::Discovery(e.to_string()))?;
    let short: String = host_id
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .take(12)
        .collect();
    let properties = [
        ("v", PROTOCOL_VERSION.to_string()),
        ("id", host_id.to_string()),
        (
            "name",
            truncate_utf8(session_name, MAX_NAME_BYTES).to_string(),
        ),
        ("fp", fingerprint_hex.to_string()),
    ];
    // An empty address list plus `enable_addr_auto` advertises every interface
    // and follows address changes (e.g. a DHCP renewal mid-service).
    let info = ServiceInfo::new(
        SERVICE_TYPE,
        &format!("LumenLive {short}"),
        &format!("lumenlive-{short}.local."),
        "",
        port,
        &properties[..],
    )
    .map_err(|e| CollabError::Discovery(e.to_string()))?
    .enable_addr_auto();
    let fullname = info.get_fullname().to_string();
    daemon
        .register(info)
        .map_err(|e| CollabError::Discovery(e.to_string()))?;
    Ok(Advertisement { daemon, fullname })
}

impl Drop for Advertisement {
    fn drop(&mut self) {
        let _ = self.daemon.unregister(&self.fullname);
        let _ = self.daemon.shutdown();
    }
}

/// A running browse. Dropping it stops browsing.
pub struct Browser {
    daemon: ServiceDaemon,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

/// Browse for hosts; `on_change` gets the full current list whenever it
/// changes.
pub fn browse(
    on_change: impl Fn(Vec<DiscoveredHost>) + Send + 'static,
) -> Result<Browser, CollabError> {
    let daemon = ServiceDaemon::new().map_err(|e| CollabError::Discovery(e.to_string()))?;
    let receiver = daemon
        .browse(SERVICE_TYPE)
        .map_err(|e| CollabError::Discovery(e.to_string()))?;
    let stop = Arc::new(AtomicBool::new(false));
    let stop_flag = stop.clone();
    let thread = std::thread::spawn(move || {
        let mut hosts: HashMap<String, DiscoveredHost> = HashMap::new();
        while !stop_flag.load(Ordering::Relaxed) {
            let Ok(event) = receiver.recv_timeout(Duration::from_millis(500)) else {
                continue;
            };
            let changed = match event {
                ServiceEvent::ServiceResolved(info) => {
                    let host = host_from_record(
                        info.get_port(),
                        info.get_addresses_v4().into_iter().collect(),
                        |key| info.get_property_val_str(key).map(str::to_string),
                    )
                    .map(|mut host| {
                        // The joiner tries these in order; put the ones it can
                        // actually reach first (read fresh: adapters change).
                        net::rank_for_joiner(&mut host.addresses, &net::local_networks());
                        host
                    });
                    match host {
                        Some(host) => {
                            hosts.insert(info.get_fullname().to_string(), host.clone())
                                != Some(host)
                        }
                        None => false,
                    }
                }
                ServiceEvent::ServiceRemoved(_, fullname) => hosts.remove(&fullname).is_some(),
                _ => false,
            };
            if changed {
                let mut list: Vec<DiscoveredHost> = hosts.values().cloned().collect();
                list.sort_by(|a, b| a.session_name.cmp(&b.session_name));
                on_change(list);
            }
        }
    });
    Ok(Browser {
        daemon,
        stop,
        thread: Some(thread),
    })
}

impl Drop for Browser {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        let _ = self.daemon.stop_browse(SERVICE_TYPE);
        let _ = self.daemon.shutdown();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn props(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let map: HashMap<String, String> = pairs
            .iter()
            .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
            .collect();
        move |k| map.get(k).cloned()
    }

    const FP: &str = "aa00000000000000000000000000000000000000000000000000000000000000";

    #[test]
    fn parses_a_valid_record() {
        let host = host_from_record(
            47_100,
            vec![Ipv4Addr::new(192, 168, 1, 9), Ipv4Addr::LOCALHOST],
            props(&[("v", "1"), ("id", "h1"), ("name", "Main Hall"), ("fp", FP)]),
        )
        .unwrap();
        assert_eq!(host.addresses, vec![Ipv4Addr::new(192, 168, 1, 9)]);
        assert_eq!(host.session_name, "Main Hall");
        assert_eq!(host.protocol_version, 1);
    }

    #[test]
    fn ignores_incomplete_records() {
        let good = [("v", "1"), ("id", "h1"), ("fp", FP)];
        assert!(host_from_record(1, vec![Ipv4Addr::new(10, 0, 0, 1)], props(&good)).is_some());
        assert!(host_from_record(1, vec![], props(&good)).is_none());
        assert!(host_from_record(0, vec![Ipv4Addr::new(10, 0, 0, 1)], props(&good)).is_none());
        assert!(host_from_record(
            1,
            vec![Ipv4Addr::new(10, 0, 0, 1)],
            props(&[("v", "1"), ("id", "h1"), ("fp", "short")])
        )
        .is_none());
        assert!(host_from_record(
            1,
            vec![Ipv4Addr::new(10, 0, 0, 1)],
            props(&[("v", "x"), ("id", "h1"), ("fp", FP)])
        )
        .is_none());
    }

    #[test]
    fn truncates_names_on_char_boundaries() {
        let name = "é".repeat(100); // 200 bytes
        let t = truncate_utf8(&name, MAX_NAME_BYTES);
        assert!(t.len() <= MAX_NAME_BYTES);
        assert!(t.chars().all(|c| c == 'é'));
    }
}
