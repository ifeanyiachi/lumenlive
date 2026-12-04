import type { Presentation, SlideElement } from "@/types/slide"

// ── PPTX font reconciliation ─────────────────────────────────────────────────
//
// A .pptx records the font family a text box was authored with (e.g. "Calibri").
// If that family isn't installed on the operator's machine, the slide renderer
// falls back to a generic sans-serif, which changes the glyph metrics, weight,
// and line wrapping — the text reads as "distorted" even though its position and
// colour imported correctly. This module lets the import flow detect those
// unmatched families up front and remap them to a font that *will* render, plus
// an optional size scale, while leaving every other style untouched.
//
// Everything here is pure (plain data in, plain data out) so it stays testable
// and never reaches for the DOM font APIs — the caller supplies the list of
// available families.

/** A user-chosen replacement for one unmatched font family (or variant). */
export interface FontSubstitution {
  /** Replacement font family to apply to affected elements. */
  family: string
  /** Multiplier applied to each affected element's fontSize (1 = unchanged). */
  scale: number
  /**
   * Replacement font weight (100–900). Omitted = keep each element's own
   * weight. Needed because a deck that used a weight-named family such as
   * "Montserrat SemiBold" loses that weight once the family is swapped out.
   */
  weight?: number
}

/**
 * One unmatched family *at one weight*, as surfaced to the operator. A deck can
 * use the same missing family at several weights (regular body, bold titles);
 * each gets its own row so it can be mapped to a matching replacement weight.
 */
export interface UnmatchedFontVariant {
  /** The family as written in the deck (original casing). */
  family: string
  /** The elements' stored `fontWeight` — part of the substitution key. */
  weight: number
  /**
   * The weight the author actually intended, for display and to seed the
   * replacement: the stored weight, or the weight implied by the family name
   * (e.g. "Calibri Light" → 300) when the element itself is plain 400.
   */
  displayWeight: number
  /** Text/scripture elements using this family at this weight. */
  count: number
}

/**
 * Web fonts bundled with the app (see `index.css`). These always render, so we
 * treat them as available even when the OS font-enumeration API omits them.
 */
export const BUNDLED_FONTS = ["Inter", "Geist", "Geist Mono", "Source Serif 4"]

/** Case/space-insensitive key for comparing font-family names. */
export function normalizeFamily(family: string): string {
  return family.trim().toLowerCase()
}

/**
 * Substitution-map key for one family at one weight. Pairs with
 * {@link normalizeFamily} keys, which act as a family-wide fallback.
 */
export function fontVariantKey(family: string, weight: number): string {
  return `${normalizeFamily(family)}|${weight}`
}

/** Font family + weight of a text/scripture element, or null for others. */
function fontVariantOf(
  el: SlideElement
): { family: string; weight: number } | null {
  if (el.type === "text" || el.type === "scripture") {
    return { family: el.fontFamily, weight: el.fontWeight }
  }
  return null
}

// ── Font weights ─────────────────────────────────────────────────────────────

/** The nine CSS weight stops offered as replacement weights. */
export const FONT_WEIGHTS = [100, 200, 300, 400, 500, 600, 700, 800, 900]

/** i18n key suffix (under `slides:format.*`) naming each weight stop. */
export type FontWeightName =
  | "thin"
  | "extraLight"
  | "light"
  | "regular"
  | "medium"
  | "semibold"
  | "bold"
  | "extraBold"
  | "black"

const WEIGHT_NAMES: Record<number, FontWeightName> = {
  100: "thin",
  200: "extraLight",
  300: "light",
  400: "regular",
  500: "medium",
  600: "semibold",
  700: "bold",
  800: "extraBold",
  900: "black",
}

/** Snap any numeric weight to the nearest 100–900 stop. */
export function snapFontWeight(weight: number): number {
  if (!Number.isFinite(weight)) return 400
  return Math.max(100, Math.min(900, Math.round(weight / 100) * 100))
}

/** The conventional name ("bold", "semibold"…) for a numeric weight. */
export function fontWeightName(weight: number): FontWeightName {
  return WEIGHT_NAMES[snapFontWeight(weight)]
}

// Weight words that Office/foundries append to a family name. Matched against
// the compacted trailing word(s), so "Semi Bold", "Semi-Bold" and "SemiBold"
// all resolve the same.
const NAME_WEIGHTS: Record<string, number> = {
  thin: 100,
  hairline: 100,
  extralight: 200,
  ultralight: 200,
  light: 300,
  regular: 400,
  normal: 400,
  book: 400,
  medium: 500,
  semibold: 600,
  demibold: 600,
  bold: 700,
  extrabold: 800,
  ultrabold: 800,
  heavy: 800,
  black: 900,
}

/**
 * The weight implied by a weight word at the end of a family name ("Calibri
 * Light" → 300, "Montserrat Semi Bold" → 600), or null if there is none. A bare
 * weight word with no family before it ("Black") is not treated as one.
 */
export function weightFromFamilyName(family: string): number | null {
  const words = family
    .trim()
    .toLowerCase()
    .split(/[\s_-]+/)
    .filter(Boolean)
  // Prefer the two-word form so "Extra Bold" beats a lone "Bold".
  if (words.length >= 3) {
    const two = NAME_WEIGHTS[words.slice(-2).join("")]
    if (two !== undefined) return two
  }
  if (words.length >= 2) {
    const one = NAME_WEIGHTS[words[words.length - 1]]
    if (one !== undefined) return one
  }
  return null
}

/**
 * The weight an element was meant to render at. The PPTX importer only knows
 * bold (700) vs not (400), so a plain-400 element in a weight-named family
 * takes the family's implied weight; an explicit non-400 weight wins.
 */
export function effectiveFontWeight(family: string, weight: number): number {
  if (weight !== 400) return weight
  return weightFromFamilyName(family) ?? weight
}

/**
 * Every distinct fontFamily referenced by the presentation's text/scripture
 * elements, in first-seen order and preserving the original casing.
 */
export function collectFontFamilies(pres: Presentation): string[] {
  const seen = new Map<string, string>()
  for (const slide of pres.slides) {
    for (const el of slide.elements) {
      const family = fontVariantOf(el)?.family
      if (!family || !family.trim()) continue
      const key = normalizeFamily(family)
      if (!seen.has(key)) seen.set(key, family)
    }
  }
  return Array.from(seen.values())
}

/**
 * Referenced families that no available family matches (case-insensitive).
 * `available` should already include {@link BUNDLED_FONTS}.
 */
export function findUnmatchedFonts(
  referenced: string[],
  available: string[]
): string[] {
  const have = new Set(available.map(normalizeFamily))
  return referenced.filter((f) => f.trim() && !have.has(normalizeFamily(f)))
}

/**
 * Every (family, weight) pair among the presentation's text/scripture elements
 * whose family isn't available, with how many elements use it. Ordered by the
 * family's first appearance, then by weight ascending, so a family's variants
 * sit together. `available` should already include {@link BUNDLED_FONTS}.
 */
export function findUnmatchedFontVariants(
  pres: Presentation,
  available: string[]
): UnmatchedFontVariant[] {
  const unmatched = new Set(
    findUnmatchedFonts(collectFontFamilies(pres), available).map(
      normalizeFamily
    )
  )
  if (unmatched.size === 0) return []

  // family key → (weight → variant); Map preserves first-seen family order.
  const byFamily = new Map<string, Map<number, UnmatchedFontVariant>>()
  for (const slide of pres.slides) {
    for (const el of slide.elements) {
      const v = fontVariantOf(el)
      if (!v) continue
      const key = normalizeFamily(v.family)
      if (!unmatched.has(key)) continue
      let weights = byFamily.get(key)
      if (!weights) {
        weights = new Map()
        byFamily.set(key, weights)
      }
      const existing = weights.get(v.weight)
      if (existing) {
        existing.count++
      } else {
        weights.set(v.weight, {
          family: v.family,
          weight: v.weight,
          displayWeight: effectiveFontWeight(v.family, v.weight),
          count: 1,
        })
      }
    }
  }

  const out: UnmatchedFontVariant[] = []
  for (const weights of byFamily.values()) {
    out.push(...[...weights.values()].sort((a, b) => a.weight - b.weight))
  }
  return out
}

// Close equivalents for the common Office fonts, so the dialog can pre-select a
// sensible default instead of dumping the user on an arbitrary first entry.
const SUGGESTIONS: Record<string, string> = {
  calibri: "Inter",
  "calibri light": "Inter",
  "segoe ui": "Inter",
  arial: "Inter",
  helvetica: "Inter",
  verdana: "Inter",
  tahoma: "Inter",
  "trebuchet ms": "Inter",
  cambria: "Source Serif 4",
  "times new roman": "Source Serif 4",
  georgia: "Source Serif 4",
  garamond: "Source Serif 4",
  consolas: "Geist Mono",
  "courier new": "Geist Mono",
}

/**
 * Suggest a replacement family for an unmatched font: a curated close match if
 * we know one and it's available, otherwise a bundled sans, otherwise whatever
 * the caller has. Used only to seed the dialog's default selection.
 */
export function suggestReplacement(
  family: string,
  available: string[]
): string {
  const has = (name: string) =>
    available.some((a) => normalizeFamily(a) === normalizeFamily(name))
  const target = SUGGESTIONS[normalizeFamily(family)]
  if (target && has(target)) return target
  if (has("Inter")) return "Inter"
  return available[0] ?? "Inter"
}

/**
 * Return a copy of `pres` with each unmatched family remapped per `subs` —
 * replacing `fontFamily`, scaling `fontSize`, and (when the substitution names
 * one) setting the weight, leaving position, colour, alignment, and every other
 * style byte-identical. `subs` is keyed by {@link fontVariantKey} for a single
 * weight, with a {@link normalizeFamily} key as a family-wide fallback.
 * Elements with no matching entry are returned unchanged (referential equality
 * preserved).
 */
export function applyFontSubstitutions(
  pres: Presentation,
  subs: Map<string, FontSubstitution>
): Presentation {
  if (subs.size === 0) return pres
  return {
    ...pres,
    slides: pres.slides.map((slide) => ({
      ...slide,
      elements: slide.elements.map((el) => {
        const v = fontVariantOf(el)
        if (!v) return el
        const sub =
          subs.get(fontVariantKey(v.family, v.weight)) ??
          subs.get(normalizeFamily(v.family))
        if (!sub) return el
        // Only text and scripture reach here (fontVariantOf gated them), and
        // both carry fontFamily + fontSize + fontWeight + bold.
        const sized = el as SlideElement & { fontSize: number }
        return {
          ...sized,
          fontFamily: sub.family,
          fontSize: Math.round(sized.fontSize * sub.scale),
          ...(sub.weight !== undefined
            ? { fontWeight: sub.weight, bold: sub.weight >= 600 }
            : {}),
        }
      }),
    })),
  }
}
