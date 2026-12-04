/**
 * Coalesce a burst of partial updates into one commit per animation frame.
 *
 * Range sliders and drag gestures fire an input event per pointer move —
 * often several per frame — and each schedule-item write rebuilds the
 * schedule, re-renders its subscribers and (for a live item) re-applies to the
 * output. Pushing through a batch merges the updates (later fields win) and
 * commits the merged object once on the next frame; `flush()` commits pending
 * work immediately (pointer-up, unmount, switching item), `cancel()` drops it.
 *
 * DOM primitive only (`requestAnimationFrame`); no React/Zustand/Tauri.
 */
export interface FrameBatch<T extends object> {
  push(update: T): void
  flush(): void
  cancel(): void
}

export function createFrameBatch<T extends object>(
  commit: (merged: T) => void
): FrameBatch<T> {
  let pending: T | null = null
  let raf = 0

  const flush = () => {
    if (raf) cancelAnimationFrame(raf)
    raf = 0
    if (!pending) return
    const merged = pending
    pending = null
    commit(merged)
  }

  return {
    push(update) {
      pending = pending ? { ...pending, ...update } : { ...update }
      if (!raf) raf = requestAnimationFrame(flush)
    },
    flush,
    cancel() {
      if (raf) cancelAnimationFrame(raf)
      raf = 0
      pending = null
    },
  }
}
