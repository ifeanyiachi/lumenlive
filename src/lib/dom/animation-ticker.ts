/**
 * One shared, throttled `requestAnimationFrame` loop for preview thumbnails.
 *
 * Every animated-background thumbnail (schedule grid, slide strips) used to run
 * its own permanent 30 fps RAF loop, so a 40-slide song with a motion
 * background meant 40 independent loops — growing as the schedule was built.
 * Subscribers here share a single loop that ticks at most {@link TICK_FPS}
 * times a second, and the loop stops entirely when nobody is subscribed.
 *
 * DOM primitive only (`requestAnimationFrame`); no React/Zustand/Tauri.
 */

/** Thumbnail animation rate — the rate the per-thumbnail loops used. */
export const TICK_FPS = 30

const subscribers = new Set<() => void>()
let raf = 0
let lastTick = 0

function frame(time: number) {
  raf = 0
  if (subscribers.size === 0) return
  if (time - lastTick >= 1000 / TICK_FPS) {
    lastTick = time
    // Copy: a callback may unsubscribe (or subscribe) while we iterate.
    for (const cb of [...subscribers]) {
      if (subscribers.has(cb)) cb()
    }
  }
  if (subscribers.size > 0) raf = requestAnimationFrame(frame)
}

/**
 * Call `cb` on every shared tick until the returned disposer runs. Safe to
 * dispose more than once.
 */
export function subscribeAnimationTick(cb: () => void): () => void {
  // Wrap so the same function can be subscribed by two owners independently.
  const entry = () => cb()
  subscribers.add(entry)
  if (!raf) raf = requestAnimationFrame(frame)
  return () => {
    subscribers.delete(entry)
    if (subscribers.size === 0 && raf) {
      cancelAnimationFrame(raf)
      raf = 0
    }
  }
}

/** Number of live subscriptions (for tests and diagnostics). */
export function animationTickSubscriberCount(): number {
  return subscribers.size
}
