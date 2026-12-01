import { describe, expect, it } from "vitest"
import {
  FALLBACK_CHAPTER_COUNT,
  chapterCountFor,
  chapterNumbers,
  scorePickerOption,
} from "./reference-picker"

describe("chapterCountFor", () => {
  it("knows the canon's chapter counts", () => {
    expect(chapterCountFor(1)).toBe(50) // Genesis
    expect(chapterCountFor(19)).toBe(150) // Psalms
    expect(chapterCountFor(31)).toBe(1) // Obadiah
    expect(chapterCountFor(43)).toBe(21) // John
    expect(chapterCountFor(66)).toBe(22) // Revelation
  })

  it("sums to the 1,189 chapters of the 66-book canon", () => {
    let total = 0
    for (let b = 1; b <= 66; b++) total += chapterCountFor(b)
    expect(total).toBe(1189)
  })

  it("falls back for books outside the table", () => {
    expect(chapterCountFor(67)).toBe(FALLBACK_CHAPTER_COUNT)
    expect(chapterCountFor(0)).toBe(FALLBACK_CHAPTER_COUNT)
  })
})

describe("chapterNumbers", () => {
  it("lists 1..n", () => {
    expect(chapterNumbers(57)).toEqual([1]) // Philemon
    expect(chapterNumbers(65)).toEqual([1]) // Jude
    expect(chapterNumbers(8)).toEqual([1, 2, 3, 4]) // Ruth
  })
})

describe("scorePickerOption", () => {
  it("shows everything for an empty search", () => {
    expect(scorePickerOption("Genesis", "")).toBe(1)
    expect(scorePickerOption("12", "  ")).toBe(1)
  })

  it("matches numbers by prefix only, exact first", () => {
    expect(scorePickerOption("1", "1")).toBe(1)
    expect(scorePickerOption("10", "1")).toBeGreaterThan(0)
    expect(scorePickerOption("1", "1")).toBeGreaterThan(
      scorePickerOption("10", "1")
    )
    expect(scorePickerOption("21", "1")).toBe(0)
    expect(scorePickerOption("102", "12")).toBe(0)
  })

  it("matches book names by prefix, ignoring case and spaces", () => {
    expect(scorePickerOption("John", "jo")).toBeGreaterThan(0)
    expect(scorePickerOption("1 John", "1jo")).toBeGreaterThan(0)
    expect(scorePickerOption("1 John", "1 jo")).toBeGreaterThan(0)
    expect(scorePickerOption("Genesis", "jo")).toBe(0)
  })

  it("ranks prefix above word-start above substring", () => {
    const prefix = scorePickerOption("John", "john")
    const wordStart = scorePickerOption("1 John", "john")
    const substring = scorePickerOption("Habakkuk", "bak")
    expect(prefix).toBeGreaterThan(wordStart)
    expect(wordStart).toBeGreaterThan(substring)
    expect(substring).toBeGreaterThan(0)
  })

  it("matches keywords such as the abbreviation", () => {
    expect(scorePickerOption("Deuteronomy", "dt", ["Dt"])).toBe(1)
    expect(scorePickerOption("Deuteronomy", "dt")).toBe(0)
  })

  it("lets a text search hit a numeric label through its keywords", () => {
    expect(
      scorePickerOption("16", "so loved", ["For God so loved the world"])
    ).toBeGreaterThan(0)
    expect(scorePickerOption("16", "lazarus", ["For God so loved"])).toBe(0)
  })
})
