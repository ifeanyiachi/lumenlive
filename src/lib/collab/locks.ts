import type { ItemLock } from "@/types/collab-session"
import type { ServiceSchedule } from "@/types/schedule"

/**
 * Soft edit locks on schedule items. Opening an item's editor asks for its
 * lock; while someone holds it, everyone else sees "<name> is editing" and
 * gets a read-only editor, and the host refuses their edits to that item.
 * The host (and co-hosts) can take a lock over.
 *
 * Each holder has at most one lock: it has one editor open at a time, so
 * asking for a new item releases the previous one. Locks are "soft": they
 * protect people from overwriting each other, not data integrity, so they end
 * on close, disconnect, or when the holder goes quiet for {@link LOCK_TTL_MS}.
 *
 * Every function returns the input array itself when nothing changed, so the
 * host can skip republishing presence.
 */

/**
 * A collaborator's lock lapses after this long without a presence update.
 * Collaborators refresh well within it (see `PRESENCE_HEARTBEAT_MS`), so only
 * a vanished machine whose connection hasn't timed out yet loses its lock.
 */
export const LOCK_TTL_MS = 60_000

export interface LockHolder {
  /** A participant id (`"host"` or a collaborator's client id). */
  id: string
  name: string
}

export function lockFor(
  locks: readonly ItemLock[],
  itemId: string
): ItemLock | undefined {
  return locks.find((l) => l.itemId === itemId)
}

/**
 * Point `holder`'s lock at `itemId` (or at nothing). Their lock on any other
 * item is released. If someone else holds `itemId`, the request fails unless
 * `takeOver` — the previous holder simply loses it.
 */
export function setEditing(
  locks: ItemLock[],
  holder: LockHolder,
  itemId: string | null,
  now: number,
  opts: { takeOver?: boolean } = {}
): { locks: ItemLock[]; granted: boolean } {
  const existing = itemId === null ? undefined : lockFor(locks, itemId)
  if (itemId !== null && existing && existing.holderId !== holder.id) {
    if (!opts.takeOver) {
      return { locks: releaseHolder(locks, holder.id), granted: false }
    }
  }
  const others = locks.filter(
    (l) => l.holderId !== holder.id && l.itemId !== itemId
  )
  if (itemId === null) {
    return {
      locks: others.length === locks.length ? locks : others,
      granted: true,
    }
  }
  const mine = existing?.holderId === holder.id ? existing : undefined
  const lock: ItemLock = {
    itemId,
    holderId: holder.id,
    holderName: holder.name,
    since: mine?.since ?? now,
    refreshedAt: now,
  }
  return { locks: [...others, lock], granted: true }
}

/** Mark every lock `holderId` has as still alive. */
export function refreshHolder(
  locks: ItemLock[],
  holderId: string,
  now: number
): ItemLock[] {
  if (!locks.some((l) => l.holderId === holderId && l.refreshedAt !== now)) {
    return locks
  }
  return locks.map((l) =>
    l.holderId === holderId ? { ...l, refreshedAt: now } : l
  )
}

/** Drop every lock `holderId` has (closed its editor, or left). */
export function releaseHolder(locks: ItemLock[], holderId: string): ItemLock[] {
  return locks.some((l) => l.holderId === holderId)
    ? locks.filter((l) => l.holderId !== holderId)
    : locks
}

/**
 * Drop locks whose holder hasn't been heard from within `ttl`. `keep` names a
 * holder that never expires — the host, whose own editor is in-process.
 */
export function expireLocks(
  locks: ItemLock[],
  now: number,
  ttl: number = LOCK_TTL_MS,
  keep?: string
): ItemLock[] {
  const alive = locks.filter(
    (l) => l.holderId === keep || now - l.refreshedAt < ttl
  )
  return alive.length === locks.length ? locks : alive
}

/** Drop locks on items that are no longer in the shared schedule. */
export function pruneLocks(
  locks: ItemLock[],
  schedule: ServiceSchedule | undefined
): ItemLock[] {
  if (locks.length === 0) return locks
  const ids = new Set(schedule?.items.map((i) => i.id))
  const kept = locks.filter((l) => ids.has(l.itemId))
  return kept.length === locks.length ? locks : kept
}

/** The first lock on any of `itemIds` held by someone other than `holderId`. */
export function lockConflict(
  locks: readonly ItemLock[],
  itemIds: readonly string[],
  holderId: string
): ItemLock | null {
  if (locks.length === 0 || itemIds.length === 0) return null
  const ids = new Set(itemIds)
  return locks.find((l) => ids.has(l.itemId) && l.holderId !== holderId) ?? null
}
