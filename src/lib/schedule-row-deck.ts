import type { ScheduleItem, SlideScheduleItem } from "@/types/schedule"
import type { Presentation, Slide } from "@/types/slide"
import type { VerseRenderData } from "@/types/broadcast"

/**
 * The multi-slide deck a schedule row expands into, normalized across the three
 * deck-bearing kinds (grouped slide, song, scripture collection). `verses[i]` is
 * the live scripture payload for `slides[i]` when the deck is a scripture
 * collection (style-only slides render nothing without it); absent otherwise.
 */
export type RowDeck = {
  slides: Slide[]
  verses?: (VerseRenderData | undefined)[]
}

/**
 * One `RowDeck` per presentation object. Schedule rows are `memo`'d leaves and
 * receive their deck as a prop, so the deck must keep its identity for as long
 * as the presentation does — a fresh `{ slides }` wrapper per render would
 * re-render every slide row on any schedule change. Keyed weakly so replaced
 * presentations (edits, regenerated song decks) drop out on their own.
 */
const presentationDecks = new WeakMap<Presentation, RowDeck>()

function deckOf(presentation: Presentation): RowDeck {
  let deck = presentationDecks.get(presentation)
  if (!deck) {
    deck = { slides: presentation.slides }
    presentationDecks.set(presentation, deck)
  }
  return deck
}

/**
 * Resolve the deck a schedule row expands into, and the slide index the item
 * starts at:
 *
 * - a song → its generated deck (`songDecks`, keyed by schedule-item id);
 * - a grouped slide item (`groupSlides !== false`) → its presentation's slides;
 * - a scripture collection → its verse deck (`scriptureDecks`);
 * - anything else → no deck.
 *
 * The returned deck is identity-stable for an unchanged source (see
 * {@link deckOf}), so it is safe to pass to a memoized row.
 */
export function resolveRowDeck(
  item: ScheduleItem,
  presById: ReadonlyMap<string, Presentation>,
  songDecks: ReadonlyMap<string, Presentation>,
  scriptureDecks: ReadonlyMap<string, RowDeck>
): { deck: RowDeck | undefined; baseSlideIndex: number } {
  if (item.type === "song") {
    const p = songDecks.get(item.id)
    return { deck: p ? deckOf(p) : undefined, baseSlideIndex: 0 }
  }
  if (item.type === "slide") {
    const si = item as SlideScheduleItem
    const pres =
      si.groupSlides !== false ? presById.get(si.presentationId) : undefined
    return {
      deck: pres ? deckOf(pres) : undefined,
      baseSlideIndex: si.slideIndex,
    }
  }
  if (item.type === "scripture") {
    return { deck: scriptureDecks.get(item.id), baseSlideIndex: 0 }
  }
  return { deck: undefined, baseSlideIndex: 0 }
}

/**
 * Which rows show their slide strip. Two sources, kept apart so the automatic
 * one can be undone without touching the operator's choices:
 *
 * - `manual` — rows the operator expanded with the chevron;
 * - `auto` — the one slide item auto-expanded because it went active.
 *
 * Previously the auto-expanded ids were added to the manual set and never
 * removed, so over a service every visited deck kept a full strip of canvas
 * thumbnails mounted. Now the auto expansion follows the active item.
 */
export interface ExpandedRows {
  manual: ReadonlySet<string>
  auto: string | null
}

export const NO_EXPANDED_ROWS: ExpandedRows = { manual: new Set(), auto: null }

export function isRowExpanded(state: ExpandedRows, itemId: string): boolean {
  return state.auto === itemId || state.manual.has(itemId)
}

/**
 * Chevron toggle: an open row (by either source) closes fully; a closed row
 * opens as a manual expansion that survives navigation.
 */
export function toggleRowExpanded(
  state: ExpandedRows,
  itemId: string
): ExpandedRows {
  const manual = new Set(state.manual)
  if (isRowExpanded(state, itemId)) {
    manual.delete(itemId)
    return { manual, auto: state.auto === itemId ? null : state.auto }
  }
  manual.add(itemId)
  return { manual, auto: state.auto }
}

/**
 * The active item changed: auto-expand it if it is a slide item, collapsing the
 * previous automatic expansion. Manual expansions are untouched. Returns the
 * same object when nothing changes, so callers can bail out of a re-render.
 */
export function followActiveItem(
  state: ExpandedRows,
  activeItem: ScheduleItem | undefined
): ExpandedRows {
  const auto = activeItem?.type === "slide" ? activeItem.id : null
  return auto === state.auto ? state : { manual: state.manual, auto }
}

/**
 * Per-item memo for derived values (the song / scripture-collection preview
 * decks). Keyed weakly by the schedule-item *object* — the store keeps an
 * item's identity until that item changes — plus a list of input deps compared
 * by identity. When the item and every dep are the same objects as last time,
 * the previous value is returned unchanged; otherwise `build` runs.
 *
 * Without it, every keystroke in one item's label regenerated every song deck
 * and every collection's verse deck in the schedule, and the fresh slide
 * objects re-rendered (and redrew) every expanded slide strip. Returning the
 * very same object for identical inputs makes the result byte-identical by
 * construction and keeps the memoized rows holding.
 */
export function createItemMemo<V>(): (
  item: object,
  deps: readonly unknown[],
  build: () => V
) => V {
  const cache = new WeakMap<object, { deps: readonly unknown[]; value: V }>()
  return (item, deps, build) => {
    const hit = cache.get(item)
    if (
      hit &&
      hit.deps.length === deps.length &&
      hit.deps.every((d, i) => d === deps[i])
    ) {
      return hit.value
    }
    const value = build()
    cache.set(item, { deps, value })
    return value
  }
}
