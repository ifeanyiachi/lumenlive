import { describe, expect, it } from "vitest"
import { indexById } from "./index-by-id"

describe("indexById", () => {
  it("looks entities up by id, matching find() (first occurrence wins)", () => {
    const a = { id: "a", n: 1 }
    const dupe = { id: "a", n: 2 }
    const b = { id: "b", n: 3 }
    const list = [a, dupe, b]
    const index = indexById(list)
    for (const id of ["a", "b", "missing"]) {
      expect(index.get(id)).toBe(list.find((x) => x.id === id))
    }
  })

  it("reuses the index for the same array and rebuilds for a new one", () => {
    const list = [{ id: "a" }]
    expect(indexById(list)).toBe(indexById(list))
    const next = [...list, { id: "b" }]
    expect(indexById(next)).not.toBe(indexById(list))
    expect(indexById(next).get("b")).toBe(next[1])
  })
})
