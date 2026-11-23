/**
 * Notifies the UI when `takeToLive` refuses content the current plan may not
 * send live. The store is the authoritative gate but can't import components,
 * so the app registers the prompt once at startup (see `App.tsx`). This lets
 * every entry path — Take button, Enter, schedule auto-advance, remote control —
 * explain a blocked take instead of failing silently.
 */
type TakeBlockedHandler = (featureKey: string) => void

let handler: TakeBlockedHandler | null = null

/** Register the UI prompt. Returns a disposer that unregisters it. */
export function setTakeBlockedHandler(next: TakeBlockedHandler): () => void {
  handler = next
  return () => {
    if (handler === next) handler = null
  }
}

/** Called by the store when a take is blocked by a missing feature. */
export function notifyTakeBlocked(featureKey: string): void {
  handler?.(featureKey)
}
