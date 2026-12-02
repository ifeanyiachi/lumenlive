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

/// A network this machine is on, for ranking another host's addresses.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LocalNet {
    pub ip: Ipv4Addr,
    pub netmask: Ipv4Addr,
    pub likely_virtual: bool,
}

impl LocalNet {
    fn contains(&self, ip: Ipv4Addr) -> bool {
        let mask = u32::from(self.netmask);
        // A zero mask would "contain" every address; treat it as unknown.
        mask != 0 && u32::from(ip) & mask == u32::from(self.ip) & mask
    }
}

/// The networks this machine is on (loopback and link-local skipped).
pub fn local_networks() -> Vec<LocalNet> {
    if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|iface| match iface.addr {
            if_addrs::IfAddr::V4(v4) => classify(&iface.name, v4.ip).map(|a| LocalNet {
                ip: v4.ip,
                netmask: v4.netmask,
                likely_virtual: a.likely_virtual,
            }),
            if_addrs::IfAddr::V6(_) => None,
        })
        .collect()
}

/// Order a discovered host's addresses best-first for *this* joiner.
///
/// A host announces every adapter it has, including Hyper-V/WSL switches
/// (`172.16.0.0/12`), which sort before `192.168.x` numerically. Trying one of
/// those first sends the joiner to an address it can't use — often its *own*
/// virtual switch, since Windows picks the same ranges on every PC — and the
/// join fails or stalls while a connect code (which carries the host's real
/// LAN address) works. So: addresses on one of our real networks first, then
/// addresses on no network we know (maybe routed), and addresses inside one
/// of our virtual networks last. Ties keep numeric order.
pub fn rank_for_joiner(addresses: &mut [Ipv4Addr], local: &[LocalNet]) {
    addresses.sort_by_key(|ip| {
        let rank = if local.iter().any(|n| !n.likely_virtual && n.contains(*ip)) {
            0
        } else if local.iter().any(|n| n.likely_virtual && n.contains(*ip)) {
            2
        } else {
            1
        };
        (rank, u32::from(*ip))
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn net(ip: [u8; 4], prefix: u32, likely_virtual: bool) -> LocalNet {
        LocalNet {
            ip: Ipv4Addr::from(ip),
            netmask: Ipv4Addr::from(u32::MAX << (32 - prefix)),
            likely_virtual,
        }
    }

    #[test]
    fn ranks_the_joiners_real_network_first() {
        // Host announces its WSL switch and its Wi-Fi; numerically the WSL
        // address comes first.
        let mut host = vec![Ipv4Addr::new(172, 24, 0, 1), Ipv4Addr::new(192, 168, 1, 24)];
        let joiner = [net([192, 168, 1, 50], 24, false), net([172, 24, 16, 1], 20, true)];
        rank_for_joiner(&mut host, &joiner);
        assert_eq!(host, [Ipv4Addr::new(192, 168, 1, 24), Ipv4Addr::new(172, 24, 0, 1)]);
    }

    #[test]
    fn puts_addresses_inside_our_own_virtual_networks_last() {
        let mut host = vec![
            Ipv4Addr::new(172, 24, 0, 1),
            Ipv4Addr::new(10, 8, 0, 5),
            Ipv4Addr::new(192, 168, 1, 24),
        ];
        // The joiner is on 192.168.1.0/24 and has its own 172.24.0.0/20 switch;
        // 10.8.0.5 is on no network it knows.
        let joiner = [net([192, 168, 1, 50], 24, false), net([172, 24, 0, 9], 20, true)];
        rank_for_joiner(&mut host, &joiner);
        assert_eq!(
            host,
            [
                Ipv4Addr::new(192, 168, 1, 24),
                Ipv4Addr::new(10, 8, 0, 5),
                Ipv4Addr::new(172, 24, 0, 1),
            ]
        );
    }

    #[test]
    fn keeps_numeric_order_when_nothing_matches() {
        let mut host = vec![Ipv4Addr::new(192, 168, 5, 2), Ipv4Addr::new(10, 0, 0, 7)];
        rank_for_joiner(&mut host, &[]);
        assert_eq!(host, [Ipv4Addr::new(10, 0, 0, 7), Ipv4Addr::new(192, 168, 5, 2)]);
    }

    #[test]
    fn ignores_a_zero_netmask() {
        let mut host = vec![Ipv4Addr::new(192, 168, 1, 24), Ipv4Addr::new(10, 0, 0, 7)];
        let joiner = [LocalNet {
            ip: Ipv4Addr::new(192, 168, 1, 50),
            netmask: Ipv4Addr::UNSPECIFIED,
            likely_virtual: true,
        }];
        rank_for_joiner(&mut host, &joiner);
        assert_eq!(host, [Ipv4Addr::new(10, 0, 0, 7), Ipv4Addr::new(192, 168, 1, 24)]);
    }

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
