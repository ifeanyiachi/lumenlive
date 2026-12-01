import type { ActiveAlert, AlertTemplate } from "@/types/alert"
import type { Slide } from "@/types/slide"
import type { Theme } from "@/types/theme"
import { presentOverlay } from "@/lib/theme/present"
import { alertOverlayContent } from "@/lib/alerts/alert-content"

/**
 * Memoised presented-slide builder for themed alerts — the alert counterpart of
 * `countdown-slide.ts`.
 *
 * The output repaints the overlay layer on every draw (and every frame while a
 * countdown, marquee or animated content is running), so rebuilding an alert's
 * slide each time would deep-clone the theme inside the draw loop (perf rule 1).
 * An alert's content never changes while it is up, so its slide is built once
 * per alert id and reused until the alert is dismissed or its theme changes.
 *
 * Not pure (module-level cache), by design. {@link resetAlertSlideCache} clears
 * it (tests).
 */

interface CacheEntry {
  theme: Theme
  slide: Slide
}

const cache = new Map<string, CacheEntry>()

/** The presented overlay slide for a live themed alert. */
export function buildAlertSlide(
  alert: ActiveAlert,
  template: AlertTemplate,
  theme: Theme
): Slide {
  const cached = cache.get(alert.id)
  if (cached && cached.theme === theme) return cached.slide
  let n = 0
  const slide = presentOverlay(
    theme,
    alertOverlayContent(template, alert.message, theme),
    () => `alert-${alert.id}-${n++}`
  )[0].slide
  cache.set(alert.id, { theme, slide })
  return slide
}

/** Drop cached slides for alerts no longer drawn (called by the painter). */
export function pruneAlertSlideCache(activeAlertIds: Iterable<string>): void {
  // The common frame has nothing cached: skip the Set allocation entirely.
  if (cache.size === 0) return
  const keep = new Set(activeAlertIds)
  for (const id of cache.keys()) if (!keep.has(id)) cache.delete(id)
}

/** Clear the whole cache. */
export function resetAlertSlideCache(): void {
  cache.clear()
}
