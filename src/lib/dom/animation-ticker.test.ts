import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

let frames: Map<number, FrameRequestCallback>
let nextId: number
let now: number

beforeEach(() => {
  vi.resetModules()
  frames = new Map()
  nextId = 0
  now = 0
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    frames.set(++nextId, cb)
    return nextId
  })
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id))
})
afterEach(() => vi.unstubAllGlobals())

/** Advance the clock and run the pending frame callbacks. */
function step(ms: number) {
  now += ms
  const pending = [...frames.values()]
  frames.clear()
  for (const cb of pending) cb(now)
}

const load = () => import("./animation-ticker")

describe("subscribeAnimationTick", () => {
  it("drives every subscriber from one shared loop", async () => {
    const { subscribeAnimationTick } = await load()
    const a = vi.fn()
    const b = vi.fn()
    subscribeAnimationTick(a)
    subscribeAnimationTick(b)
    expect(frames.size).toBe(1)
    step(40)
    expect(a).toHaveBeenCalledTimes(1)
    expect(b).toHaveBeenCalledTimes(1)
    expect(frames.size).toBe(1)
  })

  it("throttles to 30 fps", async () => {
    const { subscribeAnimationTick } = await load()
    const cb = vi.fn()
    subscribeAnimationTick(cb)
    step(40) // tick
    step(16) // too soon
    step(16) // 32ms since last tick: still under 33.3ms
    step(2) // 34ms → tick
    expect(cb).toHaveBeenCalledTimes(2)
  })

  it("stops the loop when the last subscriber leaves", async () => {
    const { subscribeAnimationTick, animationTickSubscriberCount } =
      await load()
    const stopA = subscribeAnimationTick(vi.fn())
    const stopB = subscribeAnimationTick(vi.fn())
    stopA()
    expect(frames.size).toBe(1)
    stopB()
    stopB() // idempotent
    expect(frames.size).toBe(0)
    expect(animationTickSubscriberCount()).toBe(0)
  })

  it("a subscriber removed during a tick is not called afterwards", async () => {
    const { subscribeAnimationTick } = await load()
    const late = vi.fn()
    let stopLate = () => {}
    subscribeAnimationTick(() => stopLate())
    stopLate = subscribeAnimationTick(late)
    step(40)
    expect(late).not.toHaveBeenCalled()
  })
})
