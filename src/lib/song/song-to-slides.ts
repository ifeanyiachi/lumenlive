import { BUILTIN_THEMES as NEW_BUILTINS } from "@/lib/theme/builtins"
import { resolveSongTheme } from "@/lib/theme/resolve"
import { createDefaultTextElement } from "@/lib/slide-defaults"
import type {
  AnimatedBackground,
  Presentation,
  Slide,
  SlideBackground,
  SlideElement,
  SlideTextElement,
} from "@/types/slide"
import type { Theme } from "@/types/theme"
import type {
  Song,
  SongArrangement,
  SongSection,
  SongSlideOptions,
} from "@/types/song"

/**
 * Auto slide generation (design doc §9) — the headline operator feature: expand a
 * song + arrangement into a ready-to-project `Presentation`, one or more slides
 * per section, honouring the arrangement's (possibly repeating) section order.
 *
 * PURE: no React, no Zustand, no Tauri. Given the same inputs (with `newId`/`now`
 * injected) it returns byte-identical output, so it carries a parity/golden test
 * and can be called from the editor preview, the schedule at go-live, or import.
 */

const uuid = () => crypto.randomUUID()

const FALLBACK_BACKGROUND: SlideBackground = { type: "solid", color: "#000000" }

/** The app-wide default projection options; overridden per-song and in settings. */
export const DEFAULT_SONG_SLIDE_OPTIONS: SongSlideOptions = {
  themeId: "builtin-song",
  maxLinesPerSlide: 4,
  breakOnBlankLines: true,
  includeTitleSlide: false,
  includeBlankEndSlide: true,
  showSectionLabels: false,
  fontSize: null,
  transition: "cut",
  transparentBackground: false,
}

/** Duration (ms) for non-cut slide transitions on generated song slides. */
export const SONG_SLIDE_TRANSITION_MS = 500

/**
 * Merge a per-song `Partial` override onto the global defaults, field by field —
 * an undefined override field inherits the default (matching the "inherited vs
 * overridden" UX in the editor's projection panel).
 */
export function resolveSongSlideOptions(
  defaults: SongSlideOptions,
  override?: Partial<SongSlideOptions>
): SongSlideOptions {
  return {
    themeId: override?.themeId ?? defaults.themeId,
    maxLinesPerSlide: override?.maxLinesPerSlide ?? defaults.maxLinesPerSlide,
    breakOnBlankLines:
      override?.breakOnBlankLines ?? defaults.breakOnBlankLines,
    includeTitleSlide:
      override?.includeTitleSlide ?? defaults.includeTitleSlide,
    includeBlankEndSlide:
      override?.includeBlankEndSlide ?? defaults.includeBlankEndSlide,
    showSectionLabels:
      override?.showSectionLabels ?? defaults.showSectionLabels,
    // The three fields below postdate the first release, so a persisted
    // settings object may not carry them — fall back to the app default.
    // `fontSize` uses explicit undefined checks because `null` ("inherit the
    // theme's size") is a real value that `??` would skip over.
    fontSize:
      override?.fontSize !== undefined
        ? override.fontSize
        : (defaults.fontSize ?? DEFAULT_SONG_SLIDE_OPTIONS.fontSize),
    transition:
      override?.transition ??
      defaults.transition ??
      DEFAULT_SONG_SLIDE_OPTIONS.transition,
    transparentBackground:
      override?.transparentBackground ??
      defaults.transparentBackground ??
      DEFAULT_SONG_SLIDE_OPTIONS.transparentBackground,
    animatedBackground:
      override?.animatedBackground ?? defaults.animatedBackground,
    background: override?.background ?? defaults.background,
  }
}

/**
 * Merge a per-song animated-background override onto a resolved theme
 * background. No-op unless the background is animated and an override exists;
 * returns a fresh object so callers never mutate the theme's cloned spec.
 */
function withAnimatedOverride(
  bg: SlideBackground,
  override?: Partial<AnimatedBackground>
): SlideBackground {
  if (!override || bg.type !== "animated" || !bg.animated) return bg
  return { ...bg, animated: { ...bg.animated, ...override } }
}

/**
 * Split one section's lyrics into slide-sized chunks:
 *  1. optionally break at blank lines (stanza-aware), then
 *  2. hard-wrap any stanza longer than `maxLinesPerSlide` lines.
 * Empty lines are dropped; a section that is all whitespace yields no chunks.
 */
export function chunkSectionLyrics(
  lyrics: string,
  maxLinesPerSlide: number,
  breakOnBlankLines: boolean
): string[] {
  const maxLines = Math.max(1, Math.floor(maxLinesPerSlide))
  const stanzas = breakOnBlankLines ? lyrics.split(/\n[ \t]*\n+/) : [lyrics]
  const chunks: string[] = []
  for (const stanza of stanzas) {
    const lines = stanza
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
    for (let i = 0; i < lines.length; i += maxLines) {
      chunks.push(lines.slice(i, i + maxLines).join("\n"))
    }
  }
  return chunks
}

function firstTextElement(elements?: SlideElement[]): SlideTextElement | null {
  const el = elements?.find((e): e is SlideTextElement => e.type === "text")
  return el ?? null
}

/**
 * The lyric typography template for a song {@link Theme}: its `role:"lyrics"` text
 * placeholder, or the first text element if none is tagged (a hand-authored theme).
 */
function lyricsElement(theme: Theme): SlideTextElement | null {
  const roled = theme.elements.find(
    (e): e is SlideTextElement => e.type === "text" && e.role === "lyrics"
  )
  return roled ?? firstTextElement(theme.elements)
}

/** Clone a text style template (or the app default) with a fresh id and text. */
function textFrom(
  style: SlideTextElement | null,
  text: string,
  newId: () => string
): SlideTextElement {
  const base = style ? structuredClone(style) : createDefaultTextElement()
  return { ...base, id: newId(), type: "text", text }
}

/**
 * Lay generated content onto the song theme's full authored layout, so a song
 * presents the *whole* look — logos, shapes, extra text — not just its
 * background and lyric typography.
 *
 * Every theme element is cloned (fresh id) in its authored z-order, except the
 * lyric template, whose slot is taken by `content` (the lyric/title/author
 * elements built from it). Content therefore sits exactly where the author
 * layered the placeholder: decorations drawn above it stay above. With no theme
 * (unknown id) `content` stands alone; a theme with no usable template (not
 * reachable through validation) gets its content on top of the decorations.
 *
 * A lyric-only theme — every built-in — yields exactly `content`, keeping those
 * decks byte-identical to the pre-layout output (pinned by a parity snapshot).
 */
function onThemeLayout(
  theme: Theme | undefined,
  template: SlideTextElement | null,
  content: SlideElement[],
  newId: () => string
): SlideElement[] {
  if (!theme) return content
  const out: SlideElement[] = []
  let placed = false
  for (const el of theme.elements) {
    if (el === template) {
      out.push(...content)
      placed = true
    } else {
      out.push({ ...structuredClone(el), id: newId() })
    }
  }
  if (!placed) out.push(...content)
  return out
}

function makeSlide(
  name: string,
  background: SlideBackground,
  elements: SlideElement[],
  newId: () => string,
  now: number
): Slide {
  return {
    id: newId(),
    name,
    background: structuredClone(background),
    elements,
    createdAt: now,
    updatedAt: now,
  }
}

function buildLyricSlide(
  text: string,
  section: SongSection,
  options: SongSlideOptions,
  background: SlideBackground,
  theme: Theme | undefined,
  style: SlideTextElement | null,
  newId: () => string,
  now: number
): Slide {
  const lyric = textFrom(style, text, newId)
  if (options.fontSize !== null) lyric.fontSize = options.fontSize
  const elements = onThemeLayout(theme, style, [lyric], newId)
  // The section label is operator chrome, not part of the look: keep it topmost.
  if (options.showSectionLabels) {
    elements.push({
      ...createDefaultTextElement(),
      id: newId(),
      text: section.label,
      x: 3,
      y: 3,
      width: 40,
      height: 8,
      fontSize: 20,
      fontWeight: 500,
      color: lyric.color,
      horizontalAlign: "left",
      verticalAlign: "top",
      textTransform: "uppercase",
    })
  }
  return makeSlide(section.label, background, elements, newId, now)
}

function buildTitleSlide(
  song: Song,
  background: SlideBackground,
  theme: Theme | undefined,
  style: SlideTextElement | null,
  newId: () => string,
  now: number
): Slide {
  const title = textFrom(style, song.title, newId)
  title.x = 5
  title.y = 30
  title.width = 90
  title.height = 25
  title.fontSize = 72
  title.fontWeight = 700
  title.horizontalAlign = "center"
  title.verticalAlign = "middle"

  const content: SlideElement[] = [title]
  if (song.authors.length > 0) {
    const author = textFrom(style, song.authors.join(", "), newId)
    author.x = 10
    author.y = 58
    author.width = 80
    author.height = 12
    author.fontSize = 32
    author.fontWeight = 400
    author.horizontalAlign = "center"
    author.verticalAlign = "middle"
    content.push(author)
  }
  const elements = onThemeLayout(theme, style, content, newId)
  return makeSlide("Title", background, elements, newId, now)
}

export function generateSlidesFromSong(
  song: Song,
  arrangement: SongArrangement,
  options: SongSlideOptions,
  newId: () => string = uuid,
  now: number = Date.now(),
  customThemes: Theme[] = []
): Presentation {
  // Resolve the chosen song theme in the new typed store (themeredo.md, flip VR3):
  // the built-ins plus any user-authored customs, reconciled through the legacy-id
  // alias. An unknown id resolves to nothing → a plain fallback background + default
  // lyric typography (preserving the "unknown themeId → black" behaviour).
  const songTheme = resolveSongTheme(options.themeId, [
    ...NEW_BUILTINS,
    ...customThemes,
  ])
  const themeBackground = songTheme?.background ?? FALLBACK_BACKGROUND
  // Transparent output replaces the theme background entirely (lyrics keyed over live
  // video / NDI); the theme still supplies typography and its decoration elements
  // (see `onThemeLayout`). The new Theme is a single slide
  // (no separate blank variant), so blanks reuse the same background.
  const transparent: SlideBackground = { type: "transparent" }
  // A custom background (song editor → Projection → Background) replaces the
  // theme's outright; otherwise the theme's, with any legacy animated tweak.
  const background = options.transparentBackground
    ? transparent
    : (options.background ??
      withAnimatedOverride(themeBackground, options.animatedBackground))
  const blankBackground = background
  const lyricStyle = songTheme ? lyricsElement(songTheme) : null

  const sectionById = new Map(song.sections.map((s) => [s.id, s]))
  const slides: Slide[] = []

  if (options.includeTitleSlide) {
    slides.push(
      buildTitleSlide(song, background, songTheme, lyricStyle, newId, now)
    )
  }

  // Honour the arrangement order, skipping ids that no longer resolve to a
  // section (deleting a section never corrupts an arrangement).
  for (const sectionId of arrangement.sectionIds) {
    const section = sectionById.get(sectionId)
    if (!section) continue
    for (const chunk of chunkSectionLyrics(
      section.lyrics,
      options.maxLinesPerSlide,
      options.breakOnBlankLines
    )) {
      slides.push(
        buildLyricSlide(
          chunk,
          section,
          options,
          background,
          songTheme,
          lyricStyle,
          newId,
          now
        )
      )
    }
  }

  if (options.includeBlankEndSlide) {
    // Blank clears the lyrics, not the look: the theme's decorations remain.
    const decor = onThemeLayout(songTheme, lyricStyle, [], newId)
    slides.push(makeSlide("Blank", blankBackground, decor, newId, now))
  }

  // Stamp the chosen transition on every slide; "cut" keeps the field absent
  // so pre-existing decks (and golden tests) are unchanged.
  if (options.transition !== "cut") {
    for (const slide of slides) {
      slide.transition = {
        type: options.transition,
        duration: SONG_SLIDE_TRANSITION_MS,
      }
    }
  }

  return {
    id: newId(),
    name: song.title,
    slides,
    createdAt: now,
    updatedAt: now,
  }
}
