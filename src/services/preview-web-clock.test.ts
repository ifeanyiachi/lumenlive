import { describe, expect, it } from "vitest"
import {
  readPreviewWebClock,
  registerPreviewWebClock,
} from "./preview-web-clock"

describe("preview web clock registry", () => {
  const sample = { position: 12, playing: true, sentAt: 1 }

  it("reads the registered source only for its own video", () => {
    const dispose = registerPreviewWebClock({
      videoId: "a",
      read: () => sample,
    })
    expect(readPreviewWebClock("a")).toEqual(sample)
    expect(readPreviewWebClock("b")).toBeNull()
    expect(readPreviewWebClock(undefined)).toBeNull()
    dispose()
    expect(readPreviewWebClock("a")).toBeNull()
  })

  it("a stale disposer doesn't remove a newer source", () => {
    const disposeOld = registerPreviewWebClock({
      videoId: "a",
      read: () => null,
    })
    const disposeNew = registerPreviewWebClock({
      videoId: "a",
      read: () => sample,
    })
    disposeOld()
    expect(readPreviewWebClock("a")).toEqual(sample)
    disposeNew()
  })
})
