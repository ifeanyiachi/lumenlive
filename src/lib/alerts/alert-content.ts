import type { AlertTemplate } from "@/types/alert"
import type { Theme } from "@/types/theme"
import type { OverlayContent } from "@/lib/theme/present"
import { findTextRole } from "@/lib/theme/model"

/**
 * What a themed alert writes into its overlay theme's placeholders.
 *
 * The message always lands somewhere visible, whichever placeholders the theme
 * author chose to add:
 *  - `body` + `title`: the title is the template's name ("Nursery Call") and the
 *    body is the message. When the operator sent the template as it is, the
 *    message *is* the name (`showAlertWith` falls back to it), so the body is
 *    left blank rather than repeating the name twice.
 *  - `body` only: the message.
 *  - `title` only: the message — a one-line lower third still carries it.
 *  - neither: nothing is swapped; the overlay presents as authored (a logo bug).
 *
 * PURE.
 */
export function alertOverlayContent(
  template: Pick<AlertTemplate, "name">,
  message: string,
  theme: Pick<Theme, "elements">
): OverlayContent {
  const hasTitle = !!findTextRole(theme.elements, "title")
  const hasBody = !!findTextRole(theme.elements, "body")
  if (hasBody && hasTitle) {
    return {
      type: "overlay",
      title: template.name,
      body: message === template.name ? "" : message,
    }
  }
  if (hasBody) return { type: "overlay", body: message }
  if (hasTitle) return { type: "overlay", title: message }
  return { type: "overlay" }
}
