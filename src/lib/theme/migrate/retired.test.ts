import { describe, expect, it } from "vitest"
import type { StoredTheme } from "@/types/theme"
import type { TextPlaceholderRole } from "@/types/slide"
import {
  SCRIPTURE_BUILTIN,
  OVERLAY_BUILTIN,
  SONG_BUILTIN,
} from "@/lib/theme/builtins"
import {
  createDefaultShapeElement,
  createDefaultTextElement,
} from "@/lib/slide-defaults"
import {
  decksForRetiredThemes,
  isRetiredTheme,
  partitionStoredThemes,
  retiredDeckId,
  retiredThemeToPresentation,
  type RetiredTheme,
} from "./retired"

const NOW = 1_700_000_000_000

const sermon: RetiredTheme = {
  id: "custom-sermon-1",
  name: "Grace Abounds",
  type: "sermon",
  builtin: false,
  pinned: true,
  createdAt: 1,
  updatedAt: 2,
  resolution: { width: 1920, height: 1080 },
  background: { type: "solid", color: "#101010" },
  transition: { type: "fade", duration: 400 },
  elements: [
    { ...createDefaultShapeElement(), id: "bar" },
    {
      ...createDefaultTextElement(),
      id: "title",
      role: "title",
      text: "Grace Abounds",
    },
    {
      ...createDefaultTextElement(),
      id: "points",
      // Saved before the "points" role was removed with the sermon type.
      role: "points" as unknown as TextPlaceholderRole,
      text: "1. Grace\n2. Faith",
    },
  ],
}

const announcement: RetiredTheme = {
  ...sermon,
  id: "custom-announcement-1",
  name: "Picnic",
  type: "announcement",
  transition: undefined,
}

describe("partitionStoredThemes", () => {
  it("splits live themes from retired ones, preserving order", () => {
    const stored: StoredTheme[] = [
      SCRIPTURE_BUILTIN,
      sermon,
      SONG_BUILTIN,
      announcement,
      OVERLAY_BUILTIN,
    ]
    const { live, retired } = partitionStoredThemes(stored)
    expect(live.map((t) => t.id)).toEqual([
      SCRIPTURE_BUILTIN.id,
      SONG_BUILTIN.id,
      OVERLAY_BUILTIN.id,
    ])
    expect(retired.map((t) => t.id)).toEqual([sermon.id, announcement.id])
  })

  it("recognises only sermon and announcement as retired", () => {
    expect(isRetiredTheme(sermon)).toBe(true)
    expect(isRetiredTheme(announcement)).toBe(true)
    expect(isRetiredTheme(OVERLAY_BUILTIN)).toBe(false)
  })
})

describe("retiredThemeToPresentation", () => {
  it("keeps the background, transition, text and decoration as one slide", () => {
    const deck = retiredThemeToPresentation(sermon, NOW)
    expect(deck.id).toBe(retiredDeckId(sermon.id))
    expect(deck.name).toBe("Grace Abounds")
    expect(deck.slides).toHaveLength(1)
    const [slide] = deck.slides
    expect(slide.background).toEqual(sermon.background)
    expect(slide.transition).toEqual(sermon.transition)
    expect(slide.elements.map((e) => e.type)).toEqual(["shape", "text", "text"])
    const texts = slide.elements.flatMap((e) =>
      e.type === "text" ? [e.text] : []
    )
    expect(texts).toEqual(["Grace Abounds", "1. Grace\n2. Faith"])
  })

  it("strips placeholder roles and derives stable, unique ids", () => {
    const deck = retiredThemeToPresentation(sermon, NOW)
    for (const el of deck.slides[0].elements) {
      if (el.type === "text") expect(el.role).toBeUndefined()
    }
    const ids = deck.slides[0].elements.map((e) => e.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(retiredThemeToPresentation(sermon, NOW)).toEqual(deck)
  })

  it("never mutates the source theme", () => {
    const before = structuredClone(sermon)
    retiredThemeToPresentation(sermon, NOW)
    expect(sermon).toEqual(before)
  })

  it("omits the transition when the theme had none", () => {
    const deck = retiredThemeToPresentation(announcement, NOW)
    expect(deck.slides[0].transition).toBeUndefined()
  })
})

describe("decksForRetiredThemes", () => {
  it("converts every retired theme on first run", () => {
    const decks = decksForRetiredThemes([sermon, announcement], new Set(), NOW)
    expect(decks.map((d) => d.id)).toEqual([
      retiredDeckId(sermon.id),
      retiredDeckId(announcement.id),
    ])
  })

  it("skips decks converted on an earlier launch (idempotent retry)", () => {
    const existing = new Set([retiredDeckId(sermon.id), "unrelated-deck"])
    const decks = decksForRetiredThemes([sermon, announcement], existing, NOW)
    expect(decks.map((d) => d.id)).toEqual([retiredDeckId(announcement.id)])
  })
})
