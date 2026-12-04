import { describe, it, expect } from "vitest"
import type { Presentation, Slide, SlideTextElement } from "@/types/slide"
import {
  FONT_WEIGHTS,
  applyFontSubstitutions,
  collectFontFamilies,
  effectiveFontWeight,
  findUnmatchedFontVariants,
  findUnmatchedFonts,
  fontVariantKey,
  fontWeightName,
  normalizeFamily,
  snapFontWeight,
  suggestReplacement,
  weightFromFamilyName,
} from "./pptx-fonts"

// ── Fixtures ─────────────────────────────────────────────────────────────────

function textEl(over: Partial<SlideTextElement>): SlideTextElement {
  return {
    id: crypto.randomUUID(),
    type: "text",
    text: "Hello",
    x: 10,
    y: 10,
    width: 50,
    height: 20,
    fontFamily: "Calibri",
    fontSize: 40,
    fontWeight: 400,
    bold: false,
    italic: false,
    underline: false,
    color: "#ffffff",
    horizontalAlign: "left",
    verticalAlign: "top",
    lineHeight: 1.2,
    textTransform: "none",
    ...over,
  }
}

function pres(...elements: SlideTextElement[]): Presentation {
  const slide: Slide = {
    id: crypto.randomUUID(),
    name: "Slide 1",
    background: { type: "solid", color: "#000000" },
    elements,
    createdAt: 0,
    updatedAt: 0,
  }
  return {
    id: crypto.randomUUID(),
    name: "Deck",
    slides: [slide],
    createdAt: 0,
    updatedAt: 0,
  }
}

// ── collectFontFamilies ──────────────────────────────────────────────────────

describe("collectFontFamilies", () => {
  it("returns distinct families in first-seen order, original casing", () => {
    const p = pres(
      textEl({ fontFamily: "Calibri" }),
      textEl({ fontFamily: "calibri" }),
      textEl({ fontFamily: "Cambria" })
    )
    expect(collectFontFamilies(p)).toEqual(["Calibri", "Cambria"])
  })

  it("ignores blank families", () => {
    const p = pres(
      textEl({ fontFamily: "  " }),
      textEl({ fontFamily: "Arial" })
    )
    expect(collectFontFamilies(p)).toEqual(["Arial"])
  })
})

// ── findUnmatchedFonts ───────────────────────────────────────────────────────

describe("findUnmatchedFonts", () => {
  it("flags only families with no available match (case-insensitive)", () => {
    const unmatched = findUnmatchedFonts(
      ["Calibri", "Inter", "Brand Sans"],
      ["inter", "Arial"]
    )
    expect(unmatched).toEqual(["Calibri", "Brand Sans"])
  })
})

// ── findUnmatchedFontVariants ────────────────────────────────────────────────

describe("findUnmatchedFontVariants", () => {
  it("splits each unmatched family by weight, counting case-insensitively", () => {
    const p = pres(
      textEl({ fontFamily: "Calibri", fontWeight: 700 }),
      textEl({ fontFamily: "Cambria" }),
      textEl({ fontFamily: "CALIBRI", fontWeight: 400 }),
      textEl({ fontFamily: "Calibri", fontWeight: 700 }),
      textEl({ fontFamily: "Inter", fontWeight: 700 })
    )
    expect(findUnmatchedFontVariants(p, ["Inter"])).toEqual([
      // Family first-seen order, then weight ascending within a family.
      { family: "CALIBRI", weight: 400, displayWeight: 400, count: 1 },
      { family: "Calibri", weight: 700, displayWeight: 700, count: 2 },
      { family: "Cambria", weight: 400, displayWeight: 400, count: 1 },
    ])
  })

  it("shows the weight implied by a weight-named family", () => {
    const p = pres(
      textEl({ fontFamily: "Montserrat SemiBold", fontWeight: 400 }),
      textEl({ fontFamily: "Montserrat SemiBold", fontWeight: 700 })
    )
    expect(findUnmatchedFontVariants(p, [])).toEqual([
      {
        family: "Montserrat SemiBold",
        weight: 400,
        displayWeight: 600,
        count: 1,
      },
      {
        family: "Montserrat SemiBold",
        weight: 700,
        displayWeight: 700,
        count: 1,
      },
    ])
  })

  it("returns nothing when every family is available", () => {
    const p = pres(textEl({ fontFamily: "Inter" }))
    expect(findUnmatchedFontVariants(p, ["inter"])).toEqual([])
  })
})

// ── font weights ─────────────────────────────────────────────────────────────

describe("weightFromFamilyName", () => {
  it.each([
    ["Calibri Light", 300],
    ["Montserrat SemiBold", 600],
    ["Montserrat Semi Bold", 600],
    ["Open-Sans-ExtraBold", 800],
    ["Poppins Extra Bold", 800],
    ["Arial Black", 900],
    ["Roboto Thin", 100],
    ["Source Sans Pro Medium", 500],
  ])("%s → %i", (family, weight) => {
    expect(weightFromFamilyName(family)).toBe(weight)
  })

  it("returns null without a trailing weight word", () => {
    expect(weightFromFamilyName("Calibri")).toBeNull()
    expect(weightFromFamilyName("Bold Sans Display")).toBeNull()
    // A lone weight word is the family itself, not a suffix.
    expect(weightFromFamilyName("Black")).toBeNull()
  })
})

describe("effectiveFontWeight", () => {
  it("prefers an explicit non-400 weight over the name", () => {
    expect(effectiveFontWeight("Calibri Light", 700)).toBe(700)
  })

  it("uses the name's weight for plain 400 elements", () => {
    expect(effectiveFontWeight("Calibri Light", 400)).toBe(300)
    expect(effectiveFontWeight("Calibri", 400)).toBe(400)
  })
})

describe("fontWeightName / snapFontWeight", () => {
  it("names every stop and snaps off-grid weights", () => {
    expect(FONT_WEIGHTS.map(fontWeightName)).toEqual([
      "thin",
      "extraLight",
      "light",
      "regular",
      "medium",
      "semibold",
      "bold",
      "extraBold",
      "black",
    ])
    expect(fontWeightName(650)).toBe("bold")
    expect(snapFontWeight(1000)).toBe(900)
    expect(snapFontWeight(20)).toBe(100)
    expect(snapFontWeight(Number.NaN)).toBe(400)
  })
})

// ── suggestReplacement ───────────────────────────────────────────────────────

describe("suggestReplacement", () => {
  it("uses a curated match when available", () => {
    expect(suggestReplacement("Calibri", ["Inter", "Arial"])).toBe("Inter")
    expect(suggestReplacement("Cambria", ["Source Serif 4", "Inter"])).toBe(
      "Source Serif 4"
    )
  })

  it("falls back to Inter, then the first available", () => {
    expect(suggestReplacement("Weird Font", ["Inter", "Arial"])).toBe("Inter")
    expect(suggestReplacement("Weird Font", ["Arial", "Georgia"])).toBe("Arial")
  })
})

// ── applyFontSubstitutions ───────────────────────────────────────────────────

describe("applyFontSubstitutions", () => {
  it("replaces family and scales size, leaving other styles untouched", () => {
    const p = pres(
      textEl({ fontFamily: "Calibri", fontSize: 40, color: "#abc" })
    )
    const out = applyFontSubstitutions(
      p,
      new Map([[normalizeFamily("Calibri"), { family: "Inter", scale: 1.25 }]])
    )
    const el = out.slides[0].elements[0] as SlideTextElement
    expect(el.fontFamily).toBe("Inter")
    expect(el.fontSize).toBe(50)
    // Everything else preserved.
    expect(el.color).toBe("#abc")
    expect(el.x).toBe(10)
    expect(el.horizontalAlign).toBe("left")
  })

  it("leaves unmapped families untouched (same reference)", () => {
    const p = pres(textEl({ fontFamily: "Cambria" }))
    const out = applyFontSubstitutions(
      p,
      new Map([[normalizeFamily("Calibri"), { family: "Inter", scale: 1 }]])
    )
    expect(out.slides[0].elements[0]).toBe(p.slides[0].elements[0])
  })

  it("remaps per weight variant and applies the replacement weight", () => {
    const p = pres(
      textEl({ fontFamily: "Calibri", fontWeight: 400 }),
      textEl({ fontFamily: "Calibri", fontWeight: 700, bold: true })
    )
    const out = applyFontSubstitutions(
      p,
      new Map([
        [
          fontVariantKey("Calibri", 400),
          { family: "Inter", scale: 1, weight: 300 },
        ],
        [
          fontVariantKey("Calibri", 700),
          { family: "Geist", scale: 1, weight: 600 },
        ],
      ])
    )
    const [light, semi] = out.slides[0].elements as SlideTextElement[]
    expect(light).toMatchObject({
      fontFamily: "Inter",
      fontWeight: 300,
      bold: false,
    })
    expect(semi).toMatchObject({
      fontFamily: "Geist",
      fontWeight: 600,
      bold: true,
    })
  })

  it("prefers a variant entry over a family-wide one", () => {
    const p = pres(
      textEl({ fontFamily: "Calibri", fontWeight: 400 }),
      textEl({ fontFamily: "Calibri", fontWeight: 700 })
    )
    const out = applyFontSubstitutions(
      p,
      new Map([
        [normalizeFamily("Calibri"), { family: "Inter", scale: 1 }],
        [fontVariantKey("Calibri", 700), { family: "Geist", scale: 1 }],
      ])
    )
    const [regular, bold] = out.slides[0].elements as SlideTextElement[]
    expect(regular.fontFamily).toBe("Inter")
    // No weight in the substitution → the element keeps its own.
    expect(regular.fontWeight).toBe(400)
    expect(bold.fontFamily).toBe("Geist")
    expect(bold.fontWeight).toBe(700)
  })

  it("returns the input unchanged when there are no substitutions", () => {
    const p = pres(textEl({}))
    expect(applyFontSubstitutions(p, new Map())).toBe(p)
  })

  it("does not mutate the input presentation", () => {
    const p = pres(textEl({ fontFamily: "Calibri", fontSize: 40 }))
    applyFontSubstitutions(
      p,
      new Map([[normalizeFamily("Calibri"), { family: "Inter", scale: 2 }]])
    )
    const el = p.slides[0].elements[0] as SlideTextElement
    expect(el.fontFamily).toBe("Calibri")
    expect(el.fontSize).toBe(40)
  })
})
