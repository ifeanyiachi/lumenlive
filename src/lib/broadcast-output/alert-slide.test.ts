import { beforeEach, describe, expect, it } from "vitest"
import type { ActiveAlert, AlertTemplate } from "@/types/alert"
import type { Theme } from "@/types/theme"
import { OVERLAY_BUILTIN } from "@/lib/theme/builtins"
import { findTextRole } from "@/lib/theme/model"
import {
  buildAlertSlide,
  pruneAlertSlideCache,
  resetAlertSlideCache,
} from "./alert-slide"

const alert = (id: string, message = "Parents of #42"): ActiveAlert => ({
  id,
  templateId: "nursery",
  message,
  startedAt: 0,
  duration: 0,
})
const template = { id: "nursery", name: "Nursery Call" } as AlertTemplate

beforeEach(() => resetAlertSlideCache())

describe("buildAlertSlide", () => {
  it("fills the overlay's title and message placeholders", () => {
    const slide = buildAlertSlide(alert("a1"), template, OVERLAY_BUILTIN)
    expect(findTextRole(slide.elements, "title")?.text).toBe("Nursery Call")
    expect(findTextRole(slide.elements, "body")?.text).toBe("Parents of #42")
    expect(slide.background).toEqual({ type: "transparent" })
  })

  it("builds once per alert and reuses the slide on later draws", () => {
    const first = buildAlertSlide(alert("a1"), template, OVERLAY_BUILTIN)
    expect(buildAlertSlide(alert("a1"), template, OVERLAY_BUILTIN)).toBe(first)
    expect(buildAlertSlide(alert("a2"), template, OVERLAY_BUILTIN)).not.toBe(
      first
    )
  })

  it("rebuilds when the alert's theme object changes", () => {
    const first = buildAlertSlide(alert("a1"), template, OVERLAY_BUILTIN)
    const edited: Theme = structuredClone(OVERLAY_BUILTIN)
    expect(buildAlertSlide(alert("a1"), template, edited)).not.toBe(first)
  })

  it("never mutates the source theme", () => {
    const before = structuredClone(OVERLAY_BUILTIN)
    buildAlertSlide(alert("a1"), template, OVERLAY_BUILTIN)
    expect(OVERLAY_BUILTIN).toEqual(before)
  })

  it("prune drops slides for alerts no longer on screen", () => {
    const kept = buildAlertSlide(alert("a1"), template, OVERLAY_BUILTIN)
    const dropped = buildAlertSlide(alert("a2"), template, OVERLAY_BUILTIN)
    pruneAlertSlideCache(["a1"])
    expect(buildAlertSlide(alert("a1"), template, OVERLAY_BUILTIN)).toBe(kept)
    expect(buildAlertSlide(alert("a2"), template, OVERLAY_BUILTIN)).not.toBe(
      dropped
    )
  })
})
