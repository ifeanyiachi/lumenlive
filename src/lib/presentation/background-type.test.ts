import { describe, expect, it } from "vitest"
import { switchBackgroundType } from "./background-type"
import { DEFAULT_ANIMATED_BACKGROUND } from "@/lib/slide-renderer/animated-background"
import { CONTENT_COLORS } from "@/lib/content-colors"
import type { SlideBackground } from "@/types/slide"

/**
 * The slide editor's inline type switch, verbatim from before the extraction —
 * kept here as the parity oracle for `switchBackgroundType`.
 */
function legacySetType(
  bg: SlideBackground,
  type: SlideBackground["type"]
): SlideBackground {
  switch (type) {
    case "solid":
      return { type: "solid", color: bg.color ?? CONTENT_COLORS.slideNight }
    case "gradient":
      return {
        type: "gradient",
        gradient: bg.gradient ?? {
          type: "linear",
          angle: 180,
          stops: [
            { offset: 0, color: CONTENT_COLORS.gradientFrom },
            { offset: 1, color: CONTENT_COLORS.gradientTo },
          ],
        },
      }
    case "image":
      return {
        type: "image",
        imageUrl: bg.imageUrl ?? "",
        brightness: bg.brightness ?? 1,
      }
    case "video":
      return {
        type: "video",
        videoUrl: bg.videoUrl ?? "",
        brightness: bg.brightness ?? 1,
      }
    case "animated":
      return {
        type: "animated",
        animated: bg.animated ?? DEFAULT_ANIMATED_BACKGROUND,
      }
    case "transparent":
      return { type: "transparent" }
  }
}

const TYPES: SlideBackground["type"][] = [
  "solid",
  "gradient",
  "image",
  "video",
  "animated",
  "transparent",
]

const PREVS: SlideBackground[] = [
  { type: "solid", color: "#112233" },
  {
    type: "gradient",
    gradient: {
      type: "radial",
      stops: [
        { offset: 0, color: "#000000" },
        { offset: 1, color: "#ffffff" },
      ],
    },
  },
  { type: "image", imageUrl: "asset://a.jpg", brightness: 0.5, blur: 4 },
  { type: "video", videoUrl: "asset://v.mp4", tint: "#00000080" },
  {
    type: "animated",
    animated: { ...DEFAULT_ANIMATED_BACKGROUND, speed: 1.5 },
  },
  { type: "transparent" },
]

describe("switchBackgroundType", () => {
  it("matches the slide editor's original type switch across every prev × type", () => {
    for (const prev of PREVS) {
      for (const type of TYPES) {
        expect(switchBackgroundType(prev, type)).toEqual(
          legacySetType(prev, type)
        )
      }
    }
  })

  it("seeds defaults when there is no previous background", () => {
    expect(switchBackgroundType(undefined, "solid")).toEqual({
      type: "solid",
      color: CONTENT_COLORS.slideNight,
    })
    expect(switchBackgroundType(undefined, "image")).toEqual({
      type: "image",
      imageUrl: "",
      brightness: 1,
    })
    expect(switchBackgroundType(undefined, "animated")).toEqual({
      type: "animated",
      animated: DEFAULT_ANIMATED_BACKGROUND,
    })
  })
})
