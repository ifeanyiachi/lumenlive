/**
 * Pure helpers behind the book-search "dropdowns" mode (Book / Chapter / Verse
 * pickers). The DB has no per-book chapter count, so the chapter list comes from
 * the standard 66-book canon table below; the verse list comes from the loaded
 * chapter itself, so it is always exact for the active translation.
 */

/** Chapters per book, indexed by `book_number - 1` (Genesis = 1 … Revelation = 66). */
const CANON_CHAPTER_COUNTS = [
  50, 40, 27, 36, 34, 24, 21, 4, 31, 24, 22, 25, 29, 36, 10, 13, 10, 42, 150,
  31, 12, 8, 66, 52, 5, 48, 12, 14, 3, 9, 1, 4, 7, 3, 3, 3, 2, 14, 4, 28, 16,
  24, 21, 28, 16, 16, 13, 6, 6, 4, 4, 5, 3, 6, 4, 3, 1, 13, 5, 5, 3, 5, 1, 1, 1,
  22,
] as const

/**
 * Upper bound offered for a book outside the 66-book table (e.g. an imported
 * translation with deuterocanonical books). Picking a chapter past the real end
 * just loads an empty list rather than failing.
 */
export const FALLBACK_CHAPTER_COUNT = 150

/** Number of chapters to offer for a book. */
export function chapterCountFor(bookNumber: number): number {
  return CANON_CHAPTER_COUNTS[bookNumber - 1] ?? FALLBACK_CHAPTER_COUNT
}

/** `[1, 2, …, n]` chapter numbers for a book's chapter picker. */
export function chapterNumbers(bookNumber: number): number[] {
  return Array.from({ length: chapterCountFor(bookNumber) }, (_, i) => i + 1)
}

/** Lowercase and drop whitespace/punctuation so "1 Jn", "1jn" and "1-jn" agree. */
function compact(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")
}

/**
 * Score a picker option against the search text, in cmdk's filter contract
 * (0 hides the option, higher sorts first).
 *
 * - Numeric search ("3", "16") matches numeric labels by **prefix** only, so
 *   typing "1" offers 1, 10–19, 100… but never 21 — cmdk's default fuzzy
 *   scorer would let "12" match "102" and bury the exact hit.
 * - Text search matches the label or any keyword (book abbreviation, verse
 *   text): exact > prefix > word-start > substring.
 */
export function scorePickerOption(
  label: string,
  search: string,
  keywords: readonly string[] = []
): number {
  const query = search.trim()
  if (!query) return 1

  if (/^\d+$/.test(query) && /^\d+$/.test(label)) {
    if (label === query) return 1
    return label.startsWith(query) ? 0.8 : 0
  }

  const q = compact(query)
  if (!q) return 1
  let best = 0
  for (const candidate of [label, ...keywords]) {
    best = Math.max(best, scoreText(candidate, query, q))
    if (best === 1) break
  }
  return best
}

function scoreText(candidate: string, rawQuery: string, q: string): number {
  const c = compact(candidate)
  if (!c) return 0
  if (c === q) return 1
  if (c.startsWith(q)) return 0.9
  const lowerQuery = rawQuery.trim().toLowerCase()
  const words = candidate.toLowerCase().split(/\s+/)
  if (words.some((w) => w.startsWith(lowerQuery))) return 0.7
  return c.includes(q) ? 0.4 : 0
}
