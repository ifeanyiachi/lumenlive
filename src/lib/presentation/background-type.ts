import type { SlideBackground } from "@/types/slide"
import { DEFAULT_ANIMATED_BACKGROUND } from "@/lib/slide-renderer/animated-background"
import { CONTENT_COLORS } from "@/lib/content-colors"

/**
 * A fresh background of `type`, carrying over whatever of `prev` still applies
 * (its color, gradient, media URL, animated spec, brightness). Same defaults as
 * the slide editor's type switch, so a song and a slide seed identically.
 */
export function switchBackgroundType(
  prev: SlideBackground | undefined,
  type: SlideBackground["type"]
): SlideBackground {
  switch (type) {
    case "solid":
      return { type: "solid", color: prev?.color ?? CONTENT_COLORS.slideNight }
    case "gradient":
      return {
        type: "gradient",
        gradient: prev?.gradient ?? {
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
        imageUrl: prev?.imageUrl ?? "",
        brightness: prev?.brightness ?? 1,
      }
    case "video":
      return {
        type: "video",
        videoUrl: prev?.videoUrl ?? "",
        brightness: prev?.brightness ?? 1,
      }
    case "animated":
      return {
        type: "animated",
        animated: prev?.animated ?? DEFAULT_ANIMATED_BACKGROUND,
      }
    case "transparent":
      return { type: "transparent" }
  }
}
