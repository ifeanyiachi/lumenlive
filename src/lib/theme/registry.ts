import type { Theme, ThemeType } from "@/types/theme"
import { BUILTIN_THEMES } from "./builtins"

/**
 * Pure registry helpers for the type-first theme model (themeredo.md, Phase 1).
 *
 * The full library is the code-defined built-ins followed by the user's custom
 * themes (from the themes store). Keeping the merge here — not in the store —
 * lets any consumer build the list without a store import, and keeps the store
 * holding only serializable custom data.
 */

/** The full theme library: built-ins first, then the given customs. */
export function buildThemeRegistry(customThemes: readonly Theme[]): Theme[] {
  return [...BUILTIN_THEMES, ...customThemes]
}

/** Find a theme by id across built-ins + customs, or `undefined`. */
export function findThemeById(
  customThemes: readonly Theme[],
  id: string
): Theme | undefined {
  return buildThemeRegistry(customThemes).find((t) => t.id === id)
}

/**
 * The themes of one type for a picker, with the app-wide default for that type
 * first (the Theme Manager's order), plus the id to pre-select: the default when
 * it exists in the list, else the first theme. `defaultId` is `undefined` only
 * when there are no themes of that type.
 */
export function themesForPicker(
  themes: readonly Theme[],
  type: ThemeType,
  preferredId: string | null
): { themes: Theme[]; defaultId: string | undefined } {
  const ofType = themes
    .filter((t) => t.type === type)
    .sort((a, b) => (a.id === preferredId ? -1 : b.id === preferredId ? 1 : 0))
  const hasPreferred = ofType.some((t) => t.id === preferredId)
  return {
    themes: ofType,
    defaultId: hasPreferred ? (preferredId ?? undefined) : ofType[0]?.id,
  }
}
