import type { Theme } from "@/types/theme"
import type { SlideElement } from "@/types/slide"
import { DEFAULT_THEME_RESOLUTION } from "../model"
import { placeholderTextEl, shapeEl } from "./_shared"

/**
 * Built-in Overlay themes (themeredo.md, Phase 1). Each background is
 * transparent so it composites over the live output. Overlays are also the
 * look of a themed alert: the `role:"title"` placeholder receives the alert
 * template's name and `role:"body"` its message (see `lib/alerts/alert-content`).
 */

function overlayTheme(id: string, name: string, elements: SlideElement[]) {
  return {
    id,
    name,
    type: "overlay",
    builtin: true,
    pinned: false,
    createdAt: 0,
    updatedAt: 0,
    resolution: { ...DEFAULT_THEME_RESOLUTION },
    background: { type: "transparent" },
    elements,
  } satisfies Theme
}

/** Lower Third — the primary overlay: a dark bar with a title and message. */
export const OVERLAY_BUILTIN: Theme = overlayTheme(
  "builtin-overlay",
  "Lower Third",
  [
    shapeEl(
      "overlay-bar",
      { x: 6, y: 72, width: 60, height: 18 },
      { fillColor: "rgba(2,6,23,0.72)", borderRadius: 8 }
    ),
    placeholderTextEl(
      "overlay-title",
      "title",
      { x: 9, y: 73, width: 54, height: 9 },
      {
        text: "Title",
        fontSize: 40,
        fontWeight: 700,
        horizontalAlign: "left",
        verticalAlign: "middle",
      }
    ),
    placeholderTextEl(
      "overlay-subtitle",
      "body",
      { x: 9, y: 82, width: 54, height: 7 },
      {
        text: "Message",
        fontSize: 26,
        fontWeight: 400,
        color: "#cbd5e1",
        horizontalAlign: "left",
        verticalAlign: "middle",
      }
    ),
  ]
)

/** Top Banner — a full-width strip across the top carrying the message. */
export const OVERLAY_BANNER_BUILTIN: Theme = overlayTheme(
  "builtin-overlay-banner",
  "Top Banner",
  [
    shapeEl(
      "banner-bar",
      { x: 0, y: 0, width: 100, height: 10 },
      { shapeType: "rectangle", fillColor: "#2563eb" }
    ),
    placeholderTextEl(
      "banner-message",
      "body",
      { x: 3, y: 0, width: 94, height: 10 },
      { text: "Message", fontSize: 36, fontWeight: 600 }
    ),
  ]
)

/** Full Screen Notice — a near-opaque wash with a heading and message. */
export const OVERLAY_FULLSCREEN_BUILTIN: Theme = overlayTheme(
  "builtin-overlay-fullscreen",
  "Full Screen Notice",
  [
    shapeEl(
      "notice-wash",
      { x: 0, y: 0, width: 100, height: 100 },
      { shapeType: "rectangle", fillColor: "rgba(2,6,23,0.92)" }
    ),
    placeholderTextEl(
      "notice-title",
      "title",
      { x: 8, y: 28, width: 84, height: 16 },
      { text: "Title", fontSize: 80, fontWeight: 700 }
    ),
    placeholderTextEl(
      "notice-message",
      "body",
      { x: 8, y: 46, width: 84, height: 26 },
      {
        text: "Message",
        fontSize: 44,
        fontWeight: 400,
        color: "#cbd5e1",
        verticalAlign: "top",
      }
    ),
  ]
)

/** The extra overlay looks, listed after the primary Lower Third. */
export const OVERLAY_LIBRARY_BUILTINS: Theme[] = [
  OVERLAY_BANNER_BUILTIN,
  OVERLAY_FULLSCREEN_BUILTIN,
]
