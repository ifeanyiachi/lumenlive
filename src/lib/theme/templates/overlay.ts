import type { Theme } from "@/types/theme"
import type { SlideTextElement } from "@/types/slide"
import { createTheme } from "../model"
import { placeholderTextEl, shapeEl } from "../builtins/_shared"

/**
 * The `role:"body"` text box a themed alert writes its message into, sized to
 * sit under the seeded lower-third title. Shared by the template and the
 * overlay panel's "Add message box" action so both produce the same element.
 */
export function overlayMessagePlaceholder(id: string): SlideTextElement {
  return placeholderTextEl(
    id,
    "body",
    { x: 9, y: 81, width: 54, height: 6 },
    {
      text: "Message",
      fontSize: 26,
      fontWeight: 400,
      color: "#cbd5e1",
      horizontalAlign: "left",
    }
  )
}

/**
 * Seed a fresh Overlay / Lower-third theme (themeredo.md, Phase 3). Its only hard
 * requirement is a **transparent background** so it composites over live output.
 * The seeded bar is decoration; the title and message boxes are where a themed
 * alert puts its template name and message.
 */
export function overlayTemplate(newId: () => string, now = 0): Theme {
  return createTheme(
    {
      name: "Overlay Theme",
      type: "overlay",
      background: { type: "transparent" },
      elements: [
        shapeEl(
          "lower-third-bar",
          { x: 6, y: 72, width: 60, height: 17 },
          { fillColor: "rgba(2,6,23,0.72)", borderRadius: 8 }
        ),
        placeholderTextEl(
          "title-placeholder",
          "title",
          { x: 9, y: 73, width: 54, height: 8 },
          {
            text: "Lower Third",
            fontSize: 40,
            fontWeight: 700,
            horizontalAlign: "left",
          }
        ),
        overlayMessagePlaceholder("message-placeholder"),
      ],
    },
    newId,
    now
  )
}
