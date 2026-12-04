import { describe, expect, it } from "vitest"
import type { ScheduleItem } from "@/types/schedule"
import type { Presentation } from "@/types/slide"
import {
  NO_EXPANDED_ROWS,
  createItemMemo,
  followActiveItem,
  isRowExpanded,
  resolveRowDeck,
  toggleRowExpanded,
  type RowDeck,
} from "./schedule-row-deck"

const pres = (id: string, n = 3) =>
  ({
    id,
    slides: Array.from({ length: n }, (_, i) => ({ id: `${id}-${i}` })),
  }) as unknown as Presentation

const item = (over: Record<string, unknown>) =>
  ({ id: "it", label: "x", ...over }) as unknown as ScheduleItem

describe("resolveRowDeck", () => {
  const deckPres = pres("p1")
  const songPres = pres("song-deck")
  const scripture: RowDeck = { slides: [], verses: [] }
  const presById = new Map([["p1", deckPres]])
  const songDecks = new Map([["song-item", songPres]])
  const scriptureDecks = new Map([["scr-item", scripture]])
  const resolve = (i: ScheduleItem) =>
    resolveRowDeck(i, presById, songDecks, scriptureDecks)

  it("grouped slide items use their presentation's slides and slide index", () => {
    const r = resolve(
      item({ type: "slide", presentationId: "p1", slideIndex: 2 })
    )
    expect(r.deck?.slides).toBe(deckPres.slides)
    expect(r.baseSlideIndex).toBe(2)
  })

  it("ungrouped slide items have no deck but keep their slide index", () => {
    const r = resolve(
      item({
        type: "slide",
        presentationId: "p1",
        slideIndex: 1,
        groupSlides: false,
      })
    )
    expect(r).toEqual({ deck: undefined, baseSlideIndex: 1 })
  })

  it("songs and scripture collections resolve from their deck maps", () => {
    expect(resolve(item({ id: "song-item", type: "song" })).deck?.slides).toBe(
      songPres.slides
    )
    expect(resolve(item({ id: "scr-item", type: "scripture" })).deck).toBe(
      scripture
    )
    expect(resolve(item({ type: "media" })).deck).toBeUndefined()
  })

  it("returns the same deck object for the same presentation (memo-safe)", () => {
    const a = resolve(
      item({ type: "slide", presentationId: "p1", slideIndex: 0 })
    )
    const b = resolve(
      item({ id: "other", type: "slide", presentationId: "p1", slideIndex: 1 })
    )
    expect(a.deck).toBe(b.deck)
    // A replaced presentation yields a new deck.
    const edited = pres("p1")
    const c = resolveRowDeck(
      item({ type: "slide", presentationId: "p1", slideIndex: 0 }),
      new Map([["p1", edited]]),
      songDecks,
      scriptureDecks
    )
    expect(c.deck).not.toBe(a.deck)
    expect(c.deck?.slides).toBe(edited.slides)
  })
})

describe("expanded rows", () => {
  const slideA = item({ id: "a", type: "slide" })
  const slideB = item({ id: "b", type: "slide" })
  const media = item({ id: "m", type: "media" })

  it("auto-expands the active slide item and collapses the previous one", () => {
    let s = followActiveItem(NO_EXPANDED_ROWS, slideA)
    expect(isRowExpanded(s, "a")).toBe(true)
    s = followActiveItem(s, slideB)
    expect(isRowExpanded(s, "a")).toBe(false)
    expect(isRowExpanded(s, "b")).toBe(true)
    s = followActiveItem(s, media)
    expect(isRowExpanded(s, "b")).toBe(false)
    expect(s.auto).toBeNull()
  })

  it("returns the same state when the auto row does not change", () => {
    const s = followActiveItem(NO_EXPANDED_ROWS, slideA)
    expect(followActiveItem(s, slideA)).toBe(s)
    expect(followActiveItem(NO_EXPANDED_ROWS, media)).toBe(NO_EXPANDED_ROWS)
  })

  it("manual expansions survive navigation", () => {
    let s = toggleRowExpanded(NO_EXPANDED_ROWS, "a")
    s = followActiveItem(s, slideB)
    s = followActiveItem(s, media)
    expect(isRowExpanded(s, "a")).toBe(true)
    expect(isRowExpanded(s, "b")).toBe(false)
  })

  it("toggling an auto-expanded row closes it; toggling again pins it open", () => {
    let s = followActiveItem(NO_EXPANDED_ROWS, slideA)
    s = toggleRowExpanded(s, "a")
    expect(isRowExpanded(s, "a")).toBe(false)
    s = toggleRowExpanded(s, "a")
    s = followActiveItem(s, slideB)
    expect(isRowExpanded(s, "a")).toBe(true)
  })
})

describe("createItemMemo", () => {
  it("returns the previous value while the item and deps are the same objects", () => {
    const memo = createItemMemo<{ n: number }>()
    const item = {}
    const song = { id: "s" }
    let builds = 0
    const build = () => ({ n: ++builds })
    const first = memo(item, [song, "theme"], build)
    expect(memo(item, [song, "theme"], build)).toBe(first)
    expect(builds).toBe(1)
  })

  it("rebuilds when the item object or any dep changes", () => {
    const memo = createItemMemo<number>()
    const item = {}
    const song = { id: "s" }
    let builds = 0
    const build = () => ++builds
    memo(item, [song, 1], build)
    expect(memo({ ...item }, [song, 1], build)).toBe(2) // edited item
    expect(memo(item, [{ ...song }, 1], build)).toBe(3) // edited song
    expect(memo(item, [{ ...song }, 2], build)).toBe(4) // new dep value
    expect(memo(item, [song], build)).toBe(5) // dep list shape changed
  })

  it("parity: a memo hit equals a fresh build for the same inputs", () => {
    const memo = createItemMemo<{ slides: string[] }>()
    const item = { id: "i" }
    const buildFor = (label: string) => () => ({
      slides: [`${label}-1`, `${label}-2`],
    })
    const deps = ["defaults", "themes"]
    memo(item, deps, buildFor("v"))
    expect(memo(item, deps, buildFor("v"))).toEqual(buildFor("v")())
  })
})
