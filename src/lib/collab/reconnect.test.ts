import { describe, expect, it } from "vitest"

import type { DiscoveredHost, KnownHost } from "@/types/collab-session"

import {
  certificateChanged,
  mergeDiscovered,
  normalizeKnownHosts,
  reconnectCandidates,
  reconnectDelay,
  rememberHost,
  shouldReconnect,
  shouldTryNextAddress,
} from "./reconnect"

const FP = "ab".repeat(32)
const OTHER_FP = "cd".repeat(32)

const host = (overrides: Partial<DiscoveredHost> = {}): DiscoveredHost => ({
  hostId: "h1",
  sessionName: "Main Hall",
  addresses: ["192.168.1.20"],
  port: 47613,
  fingerprint: FP,
  protocolVersion: 2,
  ...overrides,
})

const known: KnownHost = {
  hostId: "h1",
  name: "Main Hall",
  fingerprint: FP,
  addresses: [{ ip: "192.168.1.10", port: 47613 }],
  lastJoinedAt: 1,
}

describe("shouldReconnect", () => {
  it("retries network drops, never a deliberate leave or a wrong certificate", () => {
    expect(shouldReconnect({ kind: "closed" })).toBe(true)
    expect(shouldReconnect({ kind: "timed-out" })).toBe(true)
    expect(shouldReconnect({ kind: "unreachable", message: "x" })).toBe(true)
    expect(shouldReconnect({ kind: "handshake", message: "x" })).toBe(true)
    expect(shouldReconnect({ kind: "left" })).toBe(false)
    expect(shouldReconnect({ kind: "certificate-mismatch" })).toBe(false)
  })
})

describe("shouldTryNextAddress", () => {
  it("moves on after any failure before the host has spoken", () => {
    expect(shouldTryNextAddress({ kind: "unreachable", message: "x" })).toBe(
      true
    )
    expect(shouldTryNextAddress({ kind: "handshake", message: "x" })).toBe(true)
    expect(shouldTryNextAddress({ kind: "certificate-mismatch" })).toBe(true)
  })

  it("stops once the connection was up, or after a deliberate leave", () => {
    expect(shouldTryNextAddress({ kind: "timed-out" })).toBe(false)
    expect(shouldTryNextAddress({ kind: "left" })).toBe(false)
    expect(shouldTryNextAddress({ kind: "closed" })).toBe(false)
  })
})

describe("reconnectDelay", () => {
  it("backs off to every 10 s", () => {
    expect([0, 1, 2, 3, 4, 10].map(reconnectDelay)).toEqual([
      1000, 2000, 4000, 8000, 10_000, 10_000,
    ])
  })
})

describe("reconnectCandidates", () => {
  it("tries fresh announcements first, then the last known addresses", () => {
    expect(
      reconnectCandidates("h1", FP, {
        discovered: [host({ addresses: ["192.168.1.30", "10.0.0.5"] })],
        registry: [host({ addresses: ["192.168.1.30", "172.16.0.2"] })],
        known,
      })
    ).toEqual([
      { ip: "192.168.1.30", port: 47613 },
      { ip: "10.0.0.5", port: 47613 },
      { ip: "172.16.0.2", port: 47613 },
      { ip: "192.168.1.10", port: 47613 },
    ])
  })

  it("ignores other hosts and anything with a different certificate", () => {
    expect(
      reconnectCandidates("h1", FP.toUpperCase(), {
        discovered: [
          host({ hostId: "h2", addresses: ["1.1.1.1"] }),
          host({ fingerprint: OTHER_FP, addresses: ["6.6.6.6"] }),
        ],
        registry: [],
        known: undefined,
      })
    ).toEqual([])
  })

  it("follows a host that moved to another port", () => {
    expect(
      reconnectCandidates("h1", FP, {
        discovered: [host({ port: 50001, addresses: ["192.168.1.10"] })],
        registry: [],
        known,
      })
    ).toEqual([
      { ip: "192.168.1.10", port: 50001 },
      { ip: "192.168.1.10", port: 47613 },
    ])
  })
})

describe("rememberHost", () => {
  it("keeps the newest addresses first, without duplicates", () => {
    let k = rememberHost(
      {},
      {
        hostId: "h1",
        name: "Hall",
        fingerprint: FP.toUpperCase(),
        address: { ip: "a", port: 1 },
      },
      1
    )
    k = rememberHost(
      k,
      {
        hostId: "h1",
        name: "Hall",
        fingerprint: FP,
        address: { ip: "b", port: 1 },
      },
      2
    )
    k = rememberHost(
      k,
      {
        hostId: "h1",
        name: "Hall",
        fingerprint: FP,
        address: { ip: "a", port: 1 },
      },
      3
    )
    expect(k.h1).toEqual({
      hostId: "h1",
      name: "Hall",
      fingerprint: FP,
      addresses: [
        { ip: "a", port: 1 },
        { ip: "b", port: 1 },
      ],
      lastJoinedAt: 3,
    })
  })

  it("forgets the hosts joined longest ago beyond the cap", () => {
    let k: Record<string, KnownHost> = {}
    for (let n = 0; n < 25; n++) {
      k = rememberHost(
        k,
        {
          hostId: `h${n}`,
          name: "x",
          fingerprint: FP,
          address: { ip: "a", port: 1 },
        },
        n
      )
    }
    expect(Object.keys(k)).toHaveLength(20)
    expect(k.h0).toBeUndefined()
    expect(k.h24).toBeDefined()
  })
})

describe("certificateChanged", () => {
  it("flags a known host id with a different certificate", () => {
    expect(certificateChanged({ h1: known }, host())).toBe(false)
    expect(
      certificateChanged({ h1: known }, host({ fingerprint: OTHER_FP }))
    ).toBe(true)
    expect(certificateChanged({}, host({ fingerprint: OTHER_FP }))).toBe(false)
  })
})

describe("mergeDiscovered", () => {
  it("lists a host seen by mDNS and the registry once, with all addresses", () => {
    const merged = mergeDiscovered(
      [host()],
      [
        host({ addresses: ["192.168.1.20", "10.0.0.5"] }),
        host({ hostId: "h2", sessionName: "Youth" }),
      ]
    )
    expect(merged.map((h) => [h.hostId, h.addresses])).toEqual([
      ["h1", ["192.168.1.20", "10.0.0.5"]],
      ["h2", ["192.168.1.20"]],
    ])
  })

  it("keeps a same-id host with another certificate separate", () => {
    expect(
      mergeDiscovered([host()], [host({ fingerprint: OTHER_FP })])
    ).toHaveLength(2)
  })
})

describe("normalizeKnownHosts", () => {
  it("keeps well-formed entries and drops the rest", () => {
    expect(
      normalizeKnownHosts({
        h1: {
          ...known,
          fingerprint: FP.toUpperCase(),
          addresses: [{ ip: "a", port: 1 }, { ip: 2 }],
        },
        h2: { ...known, hostId: "mismatch" },
        h3: { ...known, hostId: "h3", fingerprint: "short" },
        h4: null,
      })
    ).toEqual({
      h1: { ...known, fingerprint: FP, addresses: [{ ip: "a", port: 1 }] },
    })
    expect(normalizeKnownHosts("nonsense")).toEqual({})
  })
})
