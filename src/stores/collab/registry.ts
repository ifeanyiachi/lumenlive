import { COLLAB_PROTOCOL_VERSION } from "@/lib/collab/session"
import * as registry from "@/services/collab-registry-gateway"
import type { DiscoveredHost, HostStarted } from "@/types/collab-session"

import { useAuthStore } from "../auth-store"
import { useTeamStore } from "../team-store"

/**
 * The team host registry (`services/collab-registry-gateway`), as the
 * session uses it: a host keeps itself registered while hosting, and a
 * joiner polls it while looking for hosts. Both need a signed-in user on a
 * team; without one (or while LumenBO lacks the endpoints) they quietly do
 * nothing and mDNS / connect codes still work.
 */

/** How often a joiner asks the registry while looking. */
const POLL_MS = 15_000

export type RegistryStatus = "off" | "registered" | "unavailable"

function credentials(): { token: string; organizationId: string } | null {
  const token = useAuthStore.getState().token
  const organizationId = useTeamStore.getState().selectedOrganizationId
  return token && organizationId ? { token, organizationId } : null
}

/**
 * Keep the host registered for its team until the returned function is
 * called (which also unregisters it). Reports how it's going.
 */
export function keepRegistered(
  info: HostStarted,
  name: () => string,
  onStatus: (status: RegistryStatus) => void
): () => void {
  const creds = credentials()
  if (!creds) {
    onStatus("off")
    return () => {}
  }
  let stopped = false
  const register = () => {
    void registry
      .registerHost(creds.token, {
        organizationId: creds.organizationId,
        hostId: info.hostId,
        name: name(),
        ips: info.connectCodes.map((c) => c.ip),
        port: info.port,
        fingerprint: info.fingerprint,
        protocolVersion: COLLAB_PROTOCOL_VERSION,
      })
      .then(
        () => !stopped && onStatus("registered"),
        () => !stopped && onStatus("unavailable")
      )
  }
  register()
  const timer = setInterval(register, registry.REGISTRY_HEARTBEAT_MS)
  return () => {
    stopped = true
    clearInterval(timer)
    void registry
      .unregisterHost(creds.token, creds.organizationId, info.hostId)
      .catch(() => {})
  }
}

/** Poll the team's registered hosts until the returned function is called. */
export function watchRegistry(
  onHosts: (hosts: DiscoveredHost[]) => void
): () => void {
  const creds = credentials()
  if (!creds) return () => {}
  let stopped = false
  const poll = () => {
    void registry
      .listHosts(creds.token, creds.organizationId, COLLAB_PROTOCOL_VERSION)
      .then(
        (hosts) => !stopped && onHosts(hosts),
        () => !stopped && onHosts([])
      )
  }
  poll()
  const timer = setInterval(poll, POLL_MS)
  return () => {
    stopped = true
    clearInterval(timer)
  }
}
