/**
 * In-window channel to the Program preview's YouTube clock.
 *
 * On air, the operator cues in Program preview, so its player is the position
 * the Live display and output are sent to — by the Live display's Sync, the
 * preview's own Play, and Go Live (`takeToLive`, in the store). Those callers
 * sit in different layers, so the slot lives here rather than in a component.
 *
 * It's a callback, not store state: it's read only on those actions, and a
 * per-tick position in the store would re-render every subscriber. At most one
 * Program preview exists, so a single slot is enough. Register through
 * `usePreviewWebClockSource` (hooks/use-preview-web-clock).
 */

import type { ClockSample } from "@/lib/live-output/playback-sync"

export interface PreviewWebClockSource {
  videoId: string
  /** The preview's position and play state now (null if it can't tell). */
  read: () => ClockSample | null
}

let source: PreviewWebClockSource | null = null

/** Install `next` as the source; returns a disposer that removes only it. */
export function registerPreviewWebClock(
  next: PreviewWebClockSource
): () => void {
  source = next
  return () => {
    if (source === next) source = null
  }
}

/** The Program preview's clock for `videoId`, or null if it isn't showing it. */
export function readPreviewWebClock(
  videoId: string | undefined
): ClockSample | null {
  if (!source || !videoId || source.videoId !== videoId) return null
  return source.read()
}
