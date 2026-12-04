import { describe, expect, it } from "vitest"
import { scheduledVerseKeys, verseLocationKey } from "./verse-keys"

describe("scheduledVerseKeys", () => {
  const verse = (book: number, ch: number, v: number, end = v) => ({
    type: "scripture",
    bookNumber: book,
    chapter: ch,
    verseStart: v,
    verseEnd: end,
  })

  it("keys only single-verse, non-collection scripture items", () => {
    const items = [
      verse(43, 3, 16),
      verse(1, 1, 1, 3), // a range
      { ...verse(19, 23, 1), groupCollection: true },
      { type: "song" },
      verse(45, 8, 28),
    ]
    expect(scheduledVerseKeys(items).split("\n")).toEqual([
      verseLocationKey(43, 3, 16),
      verseLocationKey(45, 8, 28),
    ])
  })

  it("returns an empty string for no verses and is stable per array", () => {
    expect(scheduledVerseKeys([])).toBe("")
    const items = [verse(43, 3, 16)]
    expect(scheduledVerseKeys(items)).toBe(scheduledVerseKeys(items))
  })
})
