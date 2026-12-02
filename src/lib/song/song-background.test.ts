import { describe, expect, it } from "vitest"
import { applySongBackgroundMode, songBackgroundMode } from "./song-background"
import { DEFAULT_SONG_SLIDE_OPTIONS } from "./song-to-slides"
import { DEFAULT_ANIMATED_BACKGROUND } from "@/lib/slide-renderer/animated-background"
import type { SlideBackground } from "@/types/slide"
import type { SongSlideOptions } from "@/types/song"

const DEFAULTS: SongSlideOptions = DEFAULT_SONG_SLIDE_OPTIONS
const THEME_SOLID: SlideBackground = { type: "solid", color: "#101010" }
const THEME_ANIMATED: SlideBackground = {
  type: "animated",
  animated: { ...DEFAULT_ANIMATED_BACKGROUND, preset: "aurora", speed: 1 },
}

describe("songBackgroundMode", () => {
  it("is 'theme' with no custom background", () => {
    expect(songBackgroundMode(DEFAULTS)).toBe("theme")
  })

  it("reports the custom background's type", () => {
    expect(
      songBackgroundMode({
        ...DEFAULTS,
        background: { type: "video", videoUrl: "x" },
      })
    ).toBe("video")
  })

  it("lets the transparent flag win over a custom background", () => {
    expect(
      songBackgroundMode({
        ...DEFAULTS,
        transparentBackground: true,
        background: { type: "solid", color: "#fff" },
      })
    ).toBe("transparent")
  })
})

describe("applySongBackgroundMode", () => {
  it("leaves unrelated overrides alone", () => {
    const next = applySongBackgroundMode(
      { themeId: "t", fontSize: 40 },
      DEFAULTS,
      "solid",
      THEME_SOLID
    )
    expect(next.themeId).toBe("t")
    expect(next.fontSize).toBe(40)
  })

  it("'theme' drops every background override so the song inherits", () => {
    const next = applySongBackgroundMode(
      {
        background: { type: "solid", color: "#fff" },
        transparentBackground: true,
        animatedBackground: { speed: 2 },
      },
      DEFAULTS,
      "theme",
      THEME_SOLID
    )
    expect(next).toEqual({})
  })

  it("'theme' stores an explicit false when the defaults are transparent", () => {
    const next = applySongBackgroundMode(
      {},
      { ...DEFAULTS, transparentBackground: true },
      "theme",
      THEME_SOLID
    )
    expect(next).toEqual({ transparentBackground: false })
  })

  it("'transparent' sets the flag and drops any custom background", () => {
    const next = applySongBackgroundMode(
      { background: { type: "solid", color: "#fff" } },
      DEFAULTS,
      "transparent",
      THEME_SOLID
    )
    expect(next).toEqual({ transparentBackground: true })
  })

  it("seeds a custom background from the theme's when nothing is set", () => {
    const next = applySongBackgroundMode({}, DEFAULTS, "solid", THEME_SOLID)
    expect(next).toEqual({ background: { type: "solid", color: "#101010" } })
  })

  it("carries the current custom background's settings across a type switch", () => {
    const next = applySongBackgroundMode(
      { background: { type: "image", imageUrl: "a.jpg", brightness: 0.4 } },
      DEFAULTS,
      "video",
      THEME_SOLID
    )
    expect(next.background).toEqual({
      type: "video",
      videoUrl: "",
      brightness: 0.4,
    })
  })

  it("'animated' on an animated theme starts from its spec plus the legacy tweak", () => {
    const next = applySongBackgroundMode(
      { animatedBackground: { speed: 1.75 } },
      DEFAULTS,
      "animated",
      THEME_ANIMATED
    )
    expect(next.animatedBackground).toBeUndefined()
    expect(next.background).toEqual({
      type: "animated",
      animated: { ...THEME_ANIMATED.animated, speed: 1.75 },
    })
  })

  it("'animated' without an animated source uses the default spec", () => {
    const next = applySongBackgroundMode({}, DEFAULTS, "animated", THEME_SOLID)
    expect(next.background).toEqual({
      type: "animated",
      animated: DEFAULT_ANIMATED_BACKGROUND,
    })
  })
})
