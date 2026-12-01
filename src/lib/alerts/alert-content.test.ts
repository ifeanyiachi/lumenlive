import { describe, expect, it } from "vitest"
import type { SlideElement } from "@/types/slide"
import {
  OVERLAY_BANNER_BUILTIN,
  OVERLAY_BUILTIN,
  SONG_BUILTIN,
} from "@/lib/theme/builtins"
import { createDefaultTextElement } from "@/lib/slide-defaults"
import { alertOverlayContent } from "./alert-content"

const template = { name: "Nursery Call" }
const titleOnly: { elements: SlideElement[] } = {
  elements: [{ ...createDefaultTextElement(), id: "t", role: "title" }],
}

describe("alertOverlayContent", () => {
  it("title + body: name in the title, message in the body", () => {
    expect(
      alertOverlayContent(template, "Parents of #42", OVERLAY_BUILTIN)
    ).toEqual({
      type: "overlay",
      title: "Nursery Call",
      body: "Parents of #42",
    })
  })

  it("title + body with no custom message: the name is not repeated", () => {
    expect(
      alertOverlayContent(template, "Nursery Call", OVERLAY_BUILTIN)
    ).toEqual({ type: "overlay", title: "Nursery Call", body: "" })
  })

  it("body only: the message", () => {
    expect(
      alertOverlayContent(template, "Parents of #42", OVERLAY_BANNER_BUILTIN)
    ).toEqual({ type: "overlay", body: "Parents of #42" })
  })

  it("title only: the message goes in the title", () => {
    expect(alertOverlayContent(template, "Parents of #42", titleOnly)).toEqual({
      type: "overlay",
      title: "Parents of #42",
    })
  })

  it("no placeholders: nothing is swapped", () => {
    // The song look's only role is "lyrics", which alerts never fill.
    expect(alertOverlayContent(template, "x", SONG_BUILTIN)).toEqual({
      type: "overlay",
    })
  })
})
