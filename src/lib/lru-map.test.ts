import { describe, expect, it, vi } from "vitest"
import { LruMap } from "./lru-map"

describe("LruMap", () => {
  it("evicts the least recently inserted entry beyond the cap", () => {
    const onEvict = vi.fn()
    const m = new LruMap<string, number>(2, onEvict)
    m.set("a", 1).set("b", 2).set("c", 3)
    expect([...m.keys()]).toEqual(["b", "c"])
    expect(onEvict).toHaveBeenCalledWith("a", 1)
  })

  it("get refreshes recency, so a key that keeps being read survives", () => {
    const m = new LruMap<string, number>(2)
    m.set("live", 1).set("b", 2)
    expect(m.get("live")).toBe(1)
    m.set("c", 3)
    expect(m.has("live")).toBe(true)
    expect(m.has("b")).toBe(false)
  })

  it("has does not refresh recency; re-setting a key does", () => {
    const m = new LruMap<string, number>(2)
    m.set("a", 1).set("b", 2)
    m.has("a")
    m.set("c", 3)
    expect(m.has("a")).toBe(false)
    m.set("b", 20)
    m.set("d", 4)
    expect([...m.entries()]).toEqual([
      ["b", 20],
      ["d", 4],
    ])
  })

  it("behaves as a Map for missing keys", () => {
    const m = new LruMap<string, number>(1)
    expect(m.get("nope")).toBeUndefined()
    expect(m instanceof Map).toBe(true)
  })
})
