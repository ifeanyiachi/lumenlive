import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createFrameBatch } from "./frame-batch"

let frames: Array<() => void>

beforeEach(() => {
  frames = []
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    frames.push(() => cb(0))
    return frames.length
  })
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames[id - 1] = () => {}
  })
})
afterEach(() => vi.unstubAllGlobals())

const runFrames = () => {
  const q = frames
  frames = []
  for (const f of q) f()
}

describe("createFrameBatch", () => {
  it("merges a burst of updates into one commit on the next frame", () => {
    const commit = vi.fn()
    const batch = createFrameBatch<{ zoom?: number; x?: number }>(commit)
    batch.push({ zoom: 1.1 })
    batch.push({ zoom: 1.2, x: 0.3 })
    batch.push({ zoom: 1.3 })
    expect(commit).not.toHaveBeenCalled()
    expect(frames).toHaveLength(1)
    runFrames()
    expect(commit).toHaveBeenCalledTimes(1)
    expect(commit).toHaveBeenCalledWith({ zoom: 1.3, x: 0.3 })
  })

  it("flush commits pending work now and the frame then does nothing", () => {
    const commit = vi.fn()
    const batch = createFrameBatch<{ v?: number }>(commit)
    batch.push({ v: 1 })
    batch.flush()
    expect(commit).toHaveBeenCalledWith({ v: 1 })
    runFrames()
    batch.flush()
    expect(commit).toHaveBeenCalledTimes(1)
  })

  it("cancel drops pending work", () => {
    const commit = vi.fn()
    const batch = createFrameBatch<{ v?: number }>(commit)
    batch.push({ v: 1 })
    batch.cancel()
    runFrames()
    expect(commit).not.toHaveBeenCalled()
  })

  it("starts a fresh batch after a commit", () => {
    const commit = vi.fn()
    const batch = createFrameBatch<{ v?: number; w?: number }>(commit)
    batch.push({ v: 1 })
    runFrames()
    batch.push({ w: 2 })
    runFrames()
    expect(commit.mock.calls).toEqual([[{ v: 1 }], [{ w: 2 }]])
  })
})
