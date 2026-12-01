import type { DiscoveredHost } from "@/types/collab-session"

import { v1 } from "./lumenbo-client"

/**
 * Gateway for the LumenBO collaboration host registry (plan phase 0.3): a
 * host registers itself for its team so teammates can find it even when the
 * network filters mDNS. Registrations expire after a short TTL, so the host
 * refreshes on a heartbeat and removes itself when it stops.
 *
 * The registry is only a hint. Joiners still pin the certificate fingerprint
 * on connect, so a wrong or stale entry can at worst fail to connect. Every
 * call may fail (offline, older backend without these endpoints); callers
 * treat failure as "no registry".
 */

/** Heartbeat well inside the server-side TTL (60 s). */
export const REGISTRY_HEARTBEAT_MS = 30_000

export interface HostRegistration {
  organizationId: string
  hostId: string
  name: string
  /** Every usable LAN address, best first. */
  ips: string[]
  port: number
  /** Full SHA-256 certificate fingerprint, lowercase hex. */
  fingerprint: string
  protocolVersion: number
}

interface RegistryHost {
  hostId: string
  name: string
  ips: string[]
  port: number
  fingerprint: string
  protocolVersion?: number
}

export function registerHost(
  token: string,
  registration: HostRegistration
): Promise<unknown> {
  return v1("/v1/collab/hosts", {
    method: "POST",
    token,
    body: registration,
  })
}

export function unregisterHost(
  token: string,
  organizationId: string,
  hostId: string
): Promise<unknown> {
  return v1(
    `/v1/collab/hosts/${encodeURIComponent(hostId)}?organizationId=${encodeURIComponent(organizationId)}`,
    { method: "DELETE", token }
  )
}

/** Hosts registered for the team, shaped like mDNS discoveries. */
export async function listHosts(
  token: string,
  organizationId: string,
  protocolVersion: number
): Promise<DiscoveredHost[]> {
  const data = await v1<{ hosts: RegistryHost[] }>(
    `/v1/collab/hosts?organizationId=${encodeURIComponent(organizationId)}`,
    { token }
  )
  return (data.hosts ?? [])
    .filter(
      (h) =>
        typeof h.hostId === "string" &&
        typeof h.fingerprint === "string" &&
        Array.isArray(h.ips) &&
        Number.isInteger(h.port)
    )
    .map((h) => ({
      hostId: h.hostId,
      sessionName: typeof h.name === "string" ? h.name : "",
      addresses: h.ips.filter((ip) => typeof ip === "string"),
      port: h.port,
      fingerprint: h.fingerprint,
      protocolVersion: h.protocolVersion ?? protocolVersion,
    }))
}
