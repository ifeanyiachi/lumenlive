/**
 * A small FIFO work queue with a concurrency cap and de-duplication by key —
 * used to generate media thumbnails in the background without flooding the
 * backend (or opening many video decoders at once in the webview).
 *
 * A job whose key is already queued or running is ignored. A job that rejects
 * is dropped (callers record failures themselves); the queue keeps draining.
 * `clear()` drops everything not yet started; running jobs finish but no new
 * ones start until more are enqueued.
 */
export interface TaskQueue<T> {
  enqueue(job: T): void
  /** Jobs queued or running. */
  size(): number
  clear(): void
}

export function createTaskQueue<T>(
  run: (job: T) => Promise<void>,
  opts: { concurrency: number; key: (job: T) => string }
): TaskQueue<T> {
  const waiting: T[] = []
  const known = new Set<string>()
  let running = 0

  const pump = () => {
    while (running < opts.concurrency && waiting.length > 0) {
      const job = waiting.shift()!
      running++
      void run(job)
        .catch(() => {})
        .finally(() => {
          running--
          known.delete(opts.key(job))
          pump()
        })
    }
  }

  return {
    enqueue(job) {
      const k = opts.key(job)
      if (known.has(k)) return
      known.add(k)
      waiting.push(job)
      pump()
    },
    size: () => waiting.length + running,
    clear() {
      for (const job of waiting) known.delete(opts.key(job))
      waiting.length = 0
    },
  }
}
