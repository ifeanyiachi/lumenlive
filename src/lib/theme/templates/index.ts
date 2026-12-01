// Type-first theme templates (themeredo.md, Phase 3). One seed `Theme` per
// `ThemeType`, each pre-loaded with exactly the placeholders its type requires so
// "New → <type>" opens the editor on the right builder. Pure: `id`/`now` are
// injected, never minted inline (matches the rest of `lib/theme/**`).

import type { Theme, ThemeType } from "@/types/theme"
import { scriptureTemplate } from "./scripture"
import { songTemplate } from "./song"
import { countdownTemplate } from "./countdown"
import { overlayMessagePlaceholder, overlayTemplate } from "./overlay"

export {
  scriptureTemplate,
  songTemplate,
  countdownTemplate,
  overlayTemplate,
  overlayMessagePlaceholder,
}

/** Every theme type, in canonical New-menu order. */
export const THEME_TYPES: readonly ThemeType[] = [
  "scripture",
  "song",
  "countdown",
  "overlay",
]

type TemplateFactory = (newId: () => string, now?: number) => Theme

const TEMPLATE_BY_TYPE: Record<ThemeType, TemplateFactory> = {
  scripture: scriptureTemplate,
  song: songTemplate,
  countdown: countdownTemplate,
  overlay: overlayTemplate,
}

/**
 * Build a fresh, editable (non-builtin) seed theme of the given type. The result
 * satisfies `validateTheme` out of the box — its required placeholders are seeded.
 */
export function createThemeFromTemplate(
  type: ThemeType,
  newId: () => string,
  now = 0
): Theme {
  return TEMPLATE_BY_TYPE[type](newId, now)
}
