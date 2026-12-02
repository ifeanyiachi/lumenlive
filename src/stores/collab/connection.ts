import * as collab from "@/lib/collab"
import type {
  DiscoveredHost,
  Disconnect,
  HostAddress,
  JoinTarget,
} from "@/types/collab-session"

import { useCollabStore } from "../collab-store"

/**
 * A collaborator's connection to its host, across drops.
 *
 * Joining tries each address the chosen host announced until one answers.
 * Once joined, a dropped connection (Wi-Fi blip, new host IP, host app
 * restart) doesn't end the session: the collaborator shows "Reconnecting…"
 * and keeps trying the host *by id* — fresh mDNS / registry announcements,
 * then the addresses it last reached (`lib/collab/reconnect`) — always pinned
 * to the certificate seen on first join, backing off to every 10 s, for up
 * to {@link collab.RECONNECT_GIVE_UP_MS}. The host recognises the device and
 * lets it straight back in; the session store then resends edits the host
 * hadn't acknowledged.
 */

export interface ConnectionDeps {
  /** Start one connection attempt (`gateway.join` with the join code). */
  connect: (target: JoinTarget) => Promise<void>
  /** Show reconnecting since `since`, or not (`null`). */
  setReconnecting: (since: number | null) => void
  /** Give up: the session is over. */
  giveUp: (reason: Disconnect) => void
  /** Hosts currently known from mDNS and the registry. */
  discovered: () => readonly DiscoveredHost[]
  /** Look for hosts while reconnecting; returns how to stop. */
  startLooking: () => () => void
  /** Connected again after a drop (not the first join). */
  rejoined: () => void
}

export interface Connection {
  /** TLS is up with `fingerprint` at `address`. */
  connected: (fingerprint: string, address: HostAddress) => void
  /** The host let us in. */
  welcomed: (hostId: string, name: string) => void
  /**
   * The connection ended. Returns true when this was handled (another
   * attempt is under way), false when the session should end.
   */
  disconnected: (reason: Disconnect) => boolean
  cancel: () => void
}

/**
 * Follow a join that the caller has just started with `initial[0]`.
 * `initial` are the addresses to try, in order (a discovered host can have
 * several).
 */
export function startConnection(
  initial: JoinTarget[],
  deps: ConnectionDeps
): Connection {
  let index = 0
  let hostId: string | null = null
  let fingerprint: string | null = null
  let address: HostAddress | null = null
  let joinedOnce = false
  let droppedAt: number | null = null
  let attempt = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopLooking: (() => void) | null = null
  let cancelled = false

  const connectTo = (target: JoinTarget) => {
    void deps.connect(target).catch(() => {
      // The attempt couldn't even start; treat it like an unreachable host.
      if (!cancelled && joinedOnce) scheduleAttempt()
    })
  }

  const tryNext = () => {
    timer = null
    if (cancelled || !hostId || !fingerprint) return
    const candidates = collab.reconnectCandidates(hostId, fingerprint, {
      discovered: deps.discovered(),
      registry: [],
      known: useCollabStore.getState().knownHosts[hostId],
    })
    if (candidates.length === 0) {
      scheduleAttempt()
      return
    }
    const next =
      candidates[(attempt - 1 + candidates.length) % candidates.length]!
    connectTo({ kind: "discovered", ip: next.ip, port: next.port, fingerprint })
  }

  const scheduleAttempt = (): boolean => {
    if (cancelled) return false
    if (
      droppedAt !== null &&
      Date.now() - droppedAt > collab.RECONNECT_GIVE_UP_MS
    ) {
      return false
    }
    if (timer) clearTimeout(timer)
    timer = setTimeout(tryNext, collab.reconnectDelay(attempt))
    attempt++
    return true
  }

  const stop = () => {
    if (timer) clearTimeout(timer)
    timer = null
    stopLooking?.()
    stopLooking = null
  }

  return {
    connected: (fp, addr) => {
      // The first certificate seen is the one trusted from then on; the
      // relay already refuses anything else on reconnect attempts (pinned).
      fingerprint ??= fp.toLowerCase()
      address = addr
    },

    welcomed: (id, name) => {
      const again = joinedOnce
      hostId = id
      joinedOnce = true
      droppedAt = null
      attempt = 0
      stop()
      deps.setReconnecting(null)
      if (fingerprint && address) {
        useCollabStore
          .getState()
          .rememberHost({ hostId: id, name, fingerprint, address }, Date.now())
      }
      if (again) deps.rejoined()
    },

    disconnected: (reason) => {
      if (cancelled) return false
      if (!joinedOnce) {
        // Still joining: try the host's other addresses before giving up.
        if (collab.shouldTryNextAddress(reason) && index + 1 < initial.length) {
          index++
          connectTo(initial[index]!)
          return true
        }
        return false
      }
      if (!collab.shouldReconnect(reason)) {
        stop()
        return false
      }
      if (droppedAt === null) {
        droppedAt = Date.now()
        deps.setReconnecting(droppedAt)
        stopLooking = deps.startLooking()
      }
      if (scheduleAttempt()) return true
      stop()
      deps.giveUp(reason)
      return true
    },

    cancel: () => {
      cancelled = true
      stop()
    },
  }
}
