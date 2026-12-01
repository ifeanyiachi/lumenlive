import type { Presentation, SlideElement } from "@/types/slide"
import type { RetiredThemeType, StoredTheme, Theme } from "@/types/theme"

/**
 * Retirement of the Sermon and Announcement theme types.
 *
 * Neither type ever had a way onto the screen of its own — the only route was
 * rebuilding the look as a slide deck — so they duplicated Slides and were
 * removed. A user's saved themes of those types still hold real work (their
 * title, points, body text and decoration), so instead of dropping them on load
 * each one is converted into a one-slide deck the user can present.
 *
 * The conversion is idempotent by construction: the deck id is derived from the
 * theme id ({@link retiredDeckId}), so the caller can skip decks that already
 * exist and re-running after a crash never duplicates them.
 *
 * PURE: no I/O; `now` is injected.
 */

export const RETIRED_THEME_TYPES: readonly RetiredThemeType[] = [
  "sermon",
  "announcement",
]

export type RetiredTheme = Extract<StoredTheme, { type: RetiredThemeType }>

export function isRetiredTheme(theme: StoredTheme): theme is RetiredTheme {
  return (RETIRED_THEME_TYPES as readonly string[]).includes(theme.type)
}

/** Split loaded records into live themes and retired ones awaiting conversion. */
export function partitionStoredThemes(stored: readonly StoredTheme[]): {
  live: Theme[]
  retired: RetiredTheme[]
} {
  const live: Theme[] = []
  const retired: RetiredTheme[] = []
  for (const theme of stored) {
    if (isRetiredTheme(theme)) retired.push(theme)
    else live.push(theme)
  }
  return { live, retired }
}

/** The deterministic id of the deck a retired theme converts into. */
export function retiredDeckId(themeId: string): string {
  return `retired-theme-${themeId}`
}

/**
 * Convert one retired theme into a one-slide deck. The slide keeps the theme's
 * background, transition and every element — the authored title/points/body
 * text is the user's content, so it stays. Placeholder `role`s are stripped: a
 * deck slide has no placeholders, and those roles no longer mean anything.
 * Element and slide ids are derived from the theme so the output is stable.
 */
export function retiredThemeToPresentation(
  theme: RetiredTheme,
  now: number
): Presentation {
  const deckId = retiredDeckId(theme.id)
  const elements: SlideElement[] = theme.elements.map((el, i) => {
    const copy = structuredClone(el)
    copy.id = `${deckId}-el-${i}`
    if (copy.type === "text") delete copy.role
    return copy
  })
  return {
    id: deckId,
    name: theme.name,
    slides: [
      {
        id: `${deckId}-slide`,
        name: theme.name,
        background: structuredClone(theme.background),
        elements,
        transition: theme.transition
          ? structuredClone(theme.transition)
          : undefined,
        createdAt: now,
        updatedAt: now,
      },
    ],
    createdAt: now,
    updatedAt: now,
  }
}

/**
 * The decks to add for `retired` themes, skipping any whose deck already exists
 * in `existingDeckIds` (converted on an earlier launch).
 */
export function decksForRetiredThemes(
  retired: readonly RetiredTheme[],
  existingDeckIds: ReadonlySet<string>,
  now: number
): Presentation[] {
  return retired
    .filter((t) => !existingDeckIds.has(retiredDeckId(t.id)))
    .map((t) => retiredThemeToPresentation(t, now))
}
