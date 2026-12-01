/**
 * Requests waiting for the host to answer (a collaborator's edit while the
 * service is live under "I approve each change"; go-live requests reuse this
 * in phase 6). Each request ends exactly once: answered, timed out (the
 * policy's `onTimeout` decides which way), or dropped because its sender
 * left. These helpers take requests out of the pending list so the caller
 * can act on each one exactly once.
 */

export interface PendingRequest {
  requestId: string
  connId: string
  expiresAt: number
}

/** Take one request out by id; `request` is undefined if it already ended. */
export function takeRequest<T extends PendingRequest>(
  requests: readonly T[],
  requestId: string
): { request: T | undefined; rest: T[] } {
  const request = requests.find((r) => r.requestId === requestId)
  return {
    request,
    rest: request ? requests.filter((r) => r !== request) : (requests as T[]),
  }
}

/** Take out every request whose time is up. */
export function takeExpired<T extends PendingRequest>(
  requests: readonly T[],
  now: number
): { expired: T[]; rest: T[] } {
  const expired = requests.filter((r) => r.expiresAt <= now)
  return {
    expired,
    rest:
      expired.length === 0
        ? (requests as T[])
        : requests.filter((r) => r.expiresAt > now),
  }
}

/** Take out every request from one connection (it disconnected). */
export function takeForConn<T extends PendingRequest>(
  requests: readonly T[],
  connId: string
): { taken: T[]; rest: T[] } {
  const taken = requests.filter((r) => r.connId === connId)
  return {
    taken,
    rest:
      taken.length === 0
        ? (requests as T[])
        : requests.filter((r) => r.connId !== connId),
  }
}

/** Milliseconds until the next request expires, or null when none are pending. */
export function nextExpiry(
  requests: readonly PendingRequest[],
  now: number
): number | null {
  if (requests.length === 0) return null
  return Math.max(0, Math.min(...requests.map((r) => r.expiresAt)) - now)
}
