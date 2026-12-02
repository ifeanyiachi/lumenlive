import type {
  DiscoveredHost,
  Disconnect,
  HostAddress,
  KnownHost,
} from "@/types/collab-session"

/**
 * Staying connected on real church networks. A collaborator addresses its
 * host by *host id*, not IP: when the connection drops (Wi-Fi blip, the host's
 * address changed, the host app restarted) it keeps trying every address it
 * can find for that host id — fresh mDNS answers first, then the team
 * registry, then the addresses it last reached — always pinned to the
 * certificate it trusted on first join. These helpers are the pure part:
 * which drops are worth retrying, in what order, how often, and the
 * remembered hosts.
 */

/** Keep trying this long after a drop (covers a host app restart). */
export const RECONNECT_GIVE_UP_MS = 15 * 60 * 1000

/** Addresses remembered per host. */
const MAX_ADDRESSES = 4
/** Hosts remembered at all. */
const MAX_KNOWN_HOSTS = 20

/**
 * Whether a drop is worth retrying. Never after leaving on purpose, and
 * never after a certificate mismatch: something answered that isn't the
 * host we trust, and retrying silently would hide that.
 */
export function shouldReconnect(reason: Disconnect): boolean {
  switch (reason.kind) {
    case "closed":
    case "timed-out":
    case "unreachable":
    case "handshake":
      return true
    case "certificate-mismatch":
    case "left":
      return false
  }
}

/**
 * While first joining a discovered host, whether a failed attempt should
 * move on to the host's next announced address. Any failure before the
 * host has spoken counts: a host announces every adapter (Hyper-V/WSL
 * switches too), and one of those can refuse the connection, stall the
 * handshake, or be answered by a *different* machine (a certificate
 * mismatch) without saying anything about the host's real address. The
 * certificate is still pinned on every attempt, so this never trusts the
 * wrong machine. Once the connection is up, a close (e.g. after a refusal),
 * a timeout (the host went quiet, perhaps mid-approval) or a deliberate leave
 * ends the attempt instead of asking again at another address.
 */
export function shouldTryNextAddress(reason: Disconnect): boolean {
  switch (reason.kind) {
    case "unreachable":
    case "handshake":
    case "certificate-mismatch":
      return true
    case "timed-out":
    case "closed":
    case "left":
      return false
  }
}

/** 1 s, 2 s, 4 s, 8 s, then every 10 s. */
export function reconnectDelay(attempt: number): number {
  return Math.min(10_000, 1000 * 2 ** Math.max(0, attempt))
}

function sameFingerprint(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase()
}

function sameAddress(a: HostAddress, b: HostAddress): boolean {
  return a.ip === b.ip && a.port === b.port
}

function dedupe(addresses: HostAddress[]): HostAddress[] {
  const out: HostAddress[] = []
  for (const a of addresses)
    if (!out.some((b) => sameAddress(a, b))) out.push(a)
  return out
}

/**
 * Where to try reaching `hostId`, best first: hosts announcing that id with
 * the trusted fingerprint (mDNS, then the registry), then the addresses it
 * was last reached at. Announcements with another fingerprint are ignored —
 * the certificate is the host's identity, the id is only a name.
 */
export function reconnectCandidates(
  hostId: string,
  fingerprint: string,
  sources: {
    discovered: readonly DiscoveredHost[]
    registry: readonly DiscoveredHost[]
    known: KnownHost | undefined
  }
): HostAddress[] {
  const announced = [...sources.discovered, ...sources.registry]
    .filter(
      (h) => h.hostId === hostId && sameFingerprint(h.fingerprint, fingerprint)
    )
    .flatMap((h) => h.addresses.map((ip) => ({ ip, port: h.port })))
  return dedupe([...announced, ...(sources.known?.addresses ?? [])])
}

/** Remember a host after a successful join (most recent first, capped). */
export function rememberHost(
  known: Readonly<Record<string, KnownHost>>,
  host: {
    hostId: string
    name: string
    fingerprint: string
    address: HostAddress
  },
  now: number
): Record<string, KnownHost> {
  const previous = known[host.hostId]
  const entry: KnownHost = {
    hostId: host.hostId,
    name: host.name,
    fingerprint: host.fingerprint.toLowerCase(),
    addresses: dedupe([host.address, ...(previous?.addresses ?? [])]).slice(
      0,
      MAX_ADDRESSES
    ),
    lastJoinedAt: now,
  }
  const next = { ...known, [host.hostId]: entry }
  const ids = Object.keys(next)
  if (ids.length <= MAX_KNOWN_HOSTS) return next
  // Forget the hosts joined longest ago.
  const keep = new Set(
    ids
      .sort((a, b) => next[b]!.lastJoinedAt - next[a]!.lastJoinedAt)
      .slice(0, MAX_KNOWN_HOSTS)
  )
  return Object.fromEntries(Object.entries(next).filter(([id]) => keep.has(id)))
}

/**
 * Known hosts as loaded from disk: anything malformed is dropped, so a damaged
 * file costs a re-join, never a crash or a wrongly trusted certificate.
 */
export function normalizeKnownHosts(raw: unknown): Record<string, KnownHost> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {}
  const out: Record<string, KnownHost> = {}
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== "object" || v === null) continue
    const h = v as Record<string, unknown>
    if (h.hostId !== id || typeof h.fingerprint !== "string") continue
    if (!/^[0-9a-f]{64}$/i.test(h.fingerprint)) continue
    const addresses = Array.isArray(h.addresses)
      ? h.addresses.filter(
          (a): a is HostAddress =>
            typeof a === "object" &&
            a !== null &&
            typeof (a as HostAddress).ip === "string" &&
            Number.isInteger((a as HostAddress).port)
        )
      : []
    out[id] = {
      hostId: id,
      name: typeof h.name === "string" ? h.name : "",
      fingerprint: h.fingerprint.toLowerCase(),
      addresses: addresses.slice(0, MAX_ADDRESSES),
      lastJoinedAt: typeof h.lastJoinedAt === "number" ? h.lastJoinedAt : 0,
    }
  }
  return out
}

/**
 * Whether a discovered host claims a known host's id with a different
 * certificate: either the host regenerated its certificate, or something is
 * impersonating it. Either way the person joining should know.
 */
export function certificateChanged(
  known: Readonly<Record<string, KnownHost>>,
  host: Pick<DiscoveredHost, "hostId" | "fingerprint">
): boolean {
  const entry = known[host.hostId]
  return !!entry && !sameFingerprint(entry.fingerprint, host.fingerprint)
}

/**
 * One list of joinable hosts from mDNS and the team registry. The same host
 * seen both ways appears once, with mDNS's details first and every address
 * from both. Registry entries can't be trusted more than mDNS ones: both are
 * only hints, and the fingerprint is checked on connect.
 */
export function mergeDiscovered(
  mdns: readonly DiscoveredHost[],
  registry: readonly DiscoveredHost[]
): DiscoveredHost[] {
  const out = mdns.map((h) => ({ ...h, addresses: [...h.addresses] }))
  for (const r of registry) {
    const same = out.find(
      (h) =>
        h.hostId === r.hostId && sameFingerprint(h.fingerprint, r.fingerprint)
    )
    if (same) {
      for (const ip of r.addresses) {
        if (!same.addresses.includes(ip)) same.addresses.push(ip)
      }
    } else {
      out.push({ ...r, addresses: [...r.addresses] })
    }
  }
  return out
}
