import { describe, expect, it } from "vitest"
import { createTaskQueue } from "./task-queue"

/** A job runner whose jobs finish only when the test resolves them. */
function controlledRunner() {
  const started: string[] = []
  const resolvers = new Map<string, (ok: boolean) => void>()
  const run = (job: string) =>
    new Promise<void>((resolve, reject) => {
      started.push(job)
      resolvers.set(job, (ok) => (ok ? resolve() : reject(new Error(job))))
    })
  const finish = async (job: string, ok = true) => {
    resolvers.get(job)!(ok)
    // Let the queue's finally() → pump() run.
    await new Promise((r) => setTimeout(r, 0))
  }
  return { started, run, finish }
}

describe("createTaskQueue", () => {
  it("runs at most `concurrency` jobs at once, in FIFO order", async () => {
    const r = controlledRunner()
    const q = createTaskQueue(r.run, { concurrency: 2, key: (j) => j })
    for (const j of ["a", "b", "c", "d"]) q.enqueue(j)
    expect(r.started).toEqual(["a", "b"])
    expect(q.size()).toBe(4)
    await r.finish("a")
    expect(r.started).toEqual(["a", "b", "c"])
    await r.finish("b", false) // a failure still frees the slot
    expect(r.started).toEqual(["a", "b", "c", "d"])
  })

  it("ignores a key that is already queued or running, but allows it again once done", async () => {
    const r = controlledRunner()
    const q = createTaskQueue(r.run, { concurrency: 1, key: (j) => j })
    q.enqueue("a")
    q.enqueue("a")
    q.enqueue("b")
    q.enqueue("b")
    expect(q.size()).toBe(2)
    await r.finish("a")
    q.enqueue("a")
    expect(q.size()).toBe(2)
  })

  it("clear() drops waiting jobs but lets running ones finish", async () => {
    const r = controlledRunner()
    const q = createTaskQueue(r.run, { concurrency: 1, key: (j) => j })
    q.enqueue("a")
    q.enqueue("b")
    q.clear()
    expect(q.size()).toBe(1)
    await r.finish("a")
    expect(r.started).toEqual(["a"])
    expect(q.size()).toBe(0)
  })
})
