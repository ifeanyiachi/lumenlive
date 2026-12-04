/**
 * Pure helpers for the two verse strings the search panel builds repeatedly:
 * the "already in queue" lookup key and the human-readable reference. Centralised
 * so the key format matches everywhere it is produced and compared.
 */

/** Location key used to dedupe against the queue: `book:chapter:verse`. */
export function verseLocationKey(
  bookNumber: number,
  chapter: number,
  verse: number
): string {
  return `${bookNumber}:${chapter}:${verse}`
}

/** Human-readable reference, e.g. `John 3:16`. */
export function verseReference(v: {
  book_name: string
  chapter: number
  verse: number
}): string {
  return `${v.book_name} ${v.chapter}:${v.verse}`
}

/** The fields of a schedule item the scheduled-verse key needs. */
interface ScheduleItemLike {
  type: string
  groupCollection?: boolean
  bookNumber?: number
  chapter?: number
  verseStart?: number
  verseEnd?: number
}

const scheduledKeyCache = new WeakMap<readonly ScheduleItemLike[], string>()

/** Separator between keys in {@link scheduledVerseKeys}' result. */
export const SCHEDULED_KEY_SEPARATOR = "\n"

/**
 * The location keys of the single-verse scripture items in a schedule, joined
 * into one string (newline-separated) — a primitive a store selector can
 * return, so the search panel re-renders only when the set of scheduled verses
 * actually changes, not on every edit to any item. Only exact single-verse
 * items count (a verse inside a range is not a duplicate the store would
 * dedupe). Memoized per items array, so repeated selector runs are O(1).
 */
export function scheduledVerseKeys(items: readonly ScheduleItemLike[]): string {
  const cached = scheduledKeyCache.get(items)
  if (cached !== undefined) return cached
  const keys: string[] = []
  for (const item of items) {
    if (
      item.type === "scripture" &&
      !item.groupCollection &&
      item.verseStart === item.verseEnd &&
      item.bookNumber !== undefined &&
      item.chapter !== undefined &&
      item.verseStart !== undefined
    ) {
      keys.push(
        verseLocationKey(item.bookNumber, item.chapter, item.verseStart)
      )
    }
  }
  const joined = keys.join(SCHEDULED_KEY_SEPARATOR)
  scheduledKeyCache.set(items, joined)
  return joined
}
