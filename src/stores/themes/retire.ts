import { decksForRetiredThemes } from "@/lib/theme/migrate/retired"
import { savePresentations } from "@/lib/presentation/persistence"
import { saveThemes } from "@/services/theme-store-gateway"
import {
  hydratePresentations,
  usePresentationStore,
} from "../presentation-store"
import { hydrateThemes, takeRetiredThemes, useThemesStore } from "./store"

/**
 * Convert saved Sermon/Announcement themes (retired types) into slide decks.
 * Runs once at boot, after both the theme and presentation stores hydrate.
 *
 * Ordering is what keeps this lossless: the decks are written to disk first,
 * and only once that write succeeds is `themes.json` rewritten without the
 * retired records. If either write fails the retired records stay on disk and
 * the next launch tries again — deterministic deck ids make the retry skip any
 * deck that did land, so nothing is duplicated.
 *
 * Lives outside `store.ts` so the themes store never imports the presentation
 * store (the presentation store already imports the themes store).
 */
export async function migrateRetiredThemes(): Promise<void> {
  await Promise.all([hydrateThemes(), hydratePresentations()])
  const retired = takeRetiredThemes()
  if (retired.length === 0) return

  try {
    const existing = new Set(
      usePresentationStore.getState().presentations.map((p) => p.id)
    )
    const decks = decksForRetiredThemes(retired, existing, Date.now())
    if (decks.length > 0) {
      usePresentationStore.setState((s) => ({
        presentations: [...s.presentations, ...decks],
      }))
    }
    const saved = await savePresentations(
      usePresentationStore.getState().presentations
    )
    if (saved) await saveThemes(useThemesStore.getState().customThemes)
  } catch {
    console.warn("[themes] Failed to convert retired themes into decks")
  }
}
