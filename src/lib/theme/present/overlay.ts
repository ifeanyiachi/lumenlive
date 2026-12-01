import type { Theme } from "@/types/theme"
import { themeToSlide } from "../render"
import { swapTextRole } from "./_shared"
import type { OverlayContent, PresentedSlide } from "./types"

/**
 * Present an Overlay / lower-third theme (themeredo.md, Phase 4).
 *
 * Overlays composite over live output via their transparent background. They
 * have no *required* placeholder, but optional `role:"title"` / `role:"body"`
 * text elements are element-swapped with `content.title` / `content.body` —
 * how a themed alert puts its message on screen. A theme without those roles,
 * or content without those fields, presents exactly as authored.
 */
export function presentOverlay(
  theme: Theme,
  content: OverlayContent,
  newId: () => string,
  now = 0
): PresentedSlide[] {
  const slide = themeToSlide(theme, newId, now)
  swapTextRole(slide.elements, "title", content.title)
  swapTextRole(slide.elements, "body", content.body)
  return [{ slide }]
}
