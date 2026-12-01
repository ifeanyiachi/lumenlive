import type {
  ItemLock,
  Participant,
  PresenceUpdate,
  SessionPresence,
} from "@/types/collab-session"

/**
 * Presence: who is in the session and which schedule item each person is
 * looking at, plus the item edit locks (`locks.ts`). The host assembles it
 * from its own selection and each collaborator's {@link PresenceUpdate} and
 * broadcasts the result; every machine indexes it per item to draw avatars on
 * schedule rows.
 */

/** The participant id the host uses for itself. */
export const HOST_PARTICIPANT_ID = "host"

/**
 * How often a joined collaborator re-sends its presence even when nothing
 * changed, keeping its edit lock alive (well inside `LOCK_TTL_MS`).
 */
export const PRESENCE_HEARTBEAT_MS = 20_000

const MAX_ID_LENGTH = 200

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

function idOrNull(v: unknown): string | null | undefined {
  if (v === null || v === undefined) return null
  return typeof v === "string" && v !== "" && v.length <= MAX_ID_LENGTH
    ? v
    : undefined
}

/** Validate a presence update from the network; malformed ones are `null`. */
export function parsePresenceUpdate(raw: unknown): PresenceUpdate | null {
  if (!isRecord(raw)) return null
  const clientId = idOrNull(raw.clientId)
  const viewingItemId = idOrNull(raw.viewingItemId)
  const editingItemId = idOrNull(raw.editingItemId)
  if (!clientId || viewingItemId === undefined || editingItemId === undefined)
    return null
  return {
    clientId,
    viewingItemId,
    editingItemId,
    takeOver: raw.takeOver === true,
  }
}

/** How a person is shown: their signed-in name, else the computer's name. */
export function participantName(
  userName: string | null | undefined,
  deviceName: string
): string {
  return userName?.trim() || deviceName
}

/** One or two letters for an avatar. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return "?"
  const letters =
    words.length === 1
      ? [...words[0]!].slice(0, 2)
      : [[...words[0]!][0], [...words[words.length - 1]!][0]]
  return letters.join("").toUpperCase()
}

/** What a schedule row shows about other people. */
export interface ItemPresence {
  /** Changes whenever anything shown for this item does. */
  key: string
  /** Others with this item selected (excluding whoever holds the lock). */
  viewers: Participant[]
  /** Someone else editing this item. */
  lock: ItemLock | null
}

/**
 * Index presence by item for the schedule rows, leaving out this machine's
 * own participant (`selfId`). Entries whose content didn't change keep their
 * previous object identity, so only the rows that changed re-render.
 */
export function indexPresence(
  presence: SessionPresence | null,
  selfId: string | null,
  prev: Readonly<Record<string, ItemPresence>> = {}
): Record<string, ItemPresence> {
  if (!presence) return {}
  const byItem = new Map<
    string,
    { viewers: Participant[]; lock: ItemLock | null }
  >()
  const entry = (itemId: string) => {
    let e = byItem.get(itemId)
    if (!e) {
      e = { viewers: [], lock: null }
      byItem.set(itemId, e)
    }
    return e
  }
  for (const lock of presence.locks) {
    if (lock.holderId !== selfId) entry(lock.itemId).lock = lock
  }
  for (const p of presence.participants) {
    if (p.id === selfId || p.viewingItemId === null) continue
    const e = entry(p.viewingItemId)
    if (e.lock?.holderId !== p.id) e.viewers.push(p)
  }
  const out: Record<string, ItemPresence> = {}
  for (const [itemId, e] of byItem) {
    const key = JSON.stringify([
      e.viewers.map((v) => [v.id, v.name, v.isHost]),
      e.lock && [e.lock.holderId, e.lock.holderName],
    ])
    const old = prev[itemId]
    out[itemId] = old?.key === key ? old : { key, ...e }
  }
  return out
}
