import type { AnimatedBackground, SlideBackground } from "@/types/slide"
import type { SongSlideOptions } from "@/types/song"
import { switchBackgroundType } from "@/lib/presentation/background-type"

/**
 * Background selection for song projection (song editor → Projection). The
 * operator picks ONE background source: the song theme's own background, or a
 * custom background of any slide type (solid/gradient/image/video/animated/
 * transparent) that overrides it. Only the chosen source's controls are shown,
 * mirroring the slide editor's background panel.
 *
 * Storage maps onto `SongSlideOptions` without a migration:
 *  - "theme"       → no `background`, `transparentBackground` false
 *  - "transparent" → `transparentBackground: true` (the pre-existing flag)
 *  - anything else → `background: SlideBackground`
 * The legacy `animatedBackground` tweak is folded into the seed when switching
 * to "animated" and cleared on every switch, since the custom background now
 * carries the full spec.
 */
export type SongBackgroundMode = "theme" | SlideBackground["type"]

/** Which background source the resolved options currently use. */
export function songBackgroundMode(
  resolved: Pick<SongSlideOptions, "transparentBackground" | "background">
): SongBackgroundMode {
  if (resolved.transparentBackground) return "transparent"
  return resolved.background?.type ?? "theme"
}

/**
 * The per-song override after switching background source to `mode`.
 *
 * `defaults` are the app-wide song defaults: when they already match the target
 * (e.g. defaults aren't transparent and we leave transparent) the field is
 * dropped rather than stored, so the song keeps inheriting. `themeBackground`
 * is the resolved theme's background, used to seed a custom background of the
 * same type (picking "animated" on an animated theme starts from its motion).
 */
export function applySongBackgroundMode(
  override: Partial<SongSlideOptions>,
  defaults: SongSlideOptions,
  mode: SongBackgroundMode,
  themeBackground: SlideBackground | undefined
): Partial<SongSlideOptions> {
  const next: Partial<SongSlideOptions> = { ...override }
  const legacyAnim = override.animatedBackground ?? defaults.animatedBackground
  delete next.animatedBackground
  delete next.background
  delete next.transparentBackground

  const wantTransparent = mode === "transparent"
  if (Boolean(defaults.transparentBackground) !== wantTransparent) {
    next.transparentBackground = wantTransparent
  }
  if (mode === "theme" || mode === "transparent") return next

  // Seed from the current custom background, else the theme's own background,
  // so switching type keeps as much of what's on screen as possible.
  const current = override.background ?? defaults.background
  let seedFrom: SlideBackground | undefined = current ?? themeBackground
  if (mode === "animated" && !current && themeBackground?.animated) {
    const animated: AnimatedBackground = {
      ...themeBackground.animated,
      ...legacyAnim,
    }
    seedFrom = { ...themeBackground, animated }
  }
  next.background = switchBackgroundType(seedFrom, mode)
  return next
}
