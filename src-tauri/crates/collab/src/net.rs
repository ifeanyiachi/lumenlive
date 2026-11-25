//! Which local addresses a host can be reached on.
//!
//! Production PCs often have several adapters (Ethernet, Wi-Fi, VPNs,
//! Hyper-V/WSL switches, virtual NDI or capture adapters). Joiners can only use
//! the real LAN ones, so each address is classified and the likeliest one is
//! offered first; the rest are still listed for the network check.

use std::net::Ipv4Addr;

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanAddress {
    pub interface: String,
    pub ip: Ipv4Addr,
    /// Looks like a virtual/VPN adapter rather than the real network.
    pub likely_virtual: bool,
    /// A private (RFC 1918) address — what a church LAN normally uses.
    pub private: bool,
}

const VIRTUAL_HINTS: &[&str] = &[
    "vethernet",
    "virtual",
    "vmware",
    "virtualbox",
    "hyper-v",
    "wsl",
    "docker",
    "loopback",
    "bluetooth",
    "tailscale",
    "zerotier",
    "wireguard",
    "vpn",
    "tap-",
    "tun",
    "npcap",
];

pub fn looks_virtual(interface: &str) -> bool {
    let name = interface.to_ascii_lowercase();
    VIRTUAL_HINTS.iter().any(|hint| name.contains(hint))
}

/// Classify one address; `None` for addresses a joiner can never use
/// (loopback, link-local, unspecified).
pub fn classify(interface: &str, ip: Ipv4Addr) -> Option<LanAddress> {
    if ip.is_loopback() || ip.is_link_local() || ip.is_unspecified() {
        return None;
    }
    Some(LanAddress {
        interface: interface.to_string(),
        ip,
        likely_virtual: looks_virtual(interface),
        private: ip.is_private(),
    })
}

/// Best-first: real adapters before virtual ones, private before public.
pub fn sort_best_first(addresses: &mut [LanAddress]) {
    addresses.sort_by_key(|a| (a.likely_virtual, !a.private));
}

/// The usable IPv4 addresses on this machine, best first.
pub fn lan_addresses() -> Vec<LanAddress> {
    let mut out: Vec<LanAddress> = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|iface| match iface.ip() {
            std::net::IpAddr::V4(ip) => classify(&iface.name, ip),
            std::net::IpAddr::V6(_) => None,
        })
        .collect();
    sort_best_first(&mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skips_unusable_addresses() {
        assert!(classify("lo", Ipv4Addr::LOCALHOST).is_none());
        assert!(classify("eth0", Ipv4Addr::new(169, 254, 3, 4)).is_none());
        assert!(classify("eth0", Ipv4Addr::UNSPECIFIED).is_none());
    }

    #[test]
    fn orders_real_private_adapters_first() {
        let mut list = vec![
            classify("vEthernet (WSL)", Ipv4Addr::new(172, 20, 0, 1)).unwrap(),
            classify("Ethernet", Ipv4Addr::new(8, 8, 8, 8)).unwrap(),
            classify("Wi-Fi", Ipv4Addr::new(192, 168, 1, 20)).unwrap(),
        ];
        sort_best_first(&mut list);
        let names: Vec<_> = list.iter().map(|a| a.interface.as_str()).collect();
        assert_eq!(names, ["Wi-Fi", "Ethernet", "vEthernet (WSL)"]);
        assert!(list[2].likely_virtual);
    }
}
