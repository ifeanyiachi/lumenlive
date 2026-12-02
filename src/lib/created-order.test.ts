import { describe, expect, it } from "vitest"
import { byCreatedDesc, sortByCreatedDesc } from "./created-order"

function item(id: string, createdAt: number) {
  return { id, createdAt }
}

describe("created order", () => {
  it("orders most-recently-created first", () => {
    const ordered = sortByCreatedDesc([
      item("older", 100),
      item("newest", 300),
      item("newer", 200),
    ])
    expect(ordered.map((i) => i.id)).toEqual(["newest", "newer", "older"])
  })

  it("keeps insertion order for items sharing a createdAt (stable)", () => {
    const ordered = sortByCreatedDesc([
      item("a", 500),
      item("b", 500),
      item("c", 500),
    ])
    expect(ordered.map((i) => i.id)).toEqual(["a", "b", "c"])
  })

  it("puts a whole fresh batch above everything older", () => {
    // Mirrors the stores: existing entries first, fresh batch appended last.
    const ordered = sortByCreatedDesc([
      item("old1", 10),
      item("old2", 10),
      item("new1", 99),
      item("new2", 99),
    ])
    expect(ordered.map((i) => i.id)).toEqual(["new1", "new2", "old1", "old2"])
  })

  it("does not mutate the input array", () => {
    const input = [item("a", 1), item("b", 2)]
    sortByCreatedDesc(input)
    expect(input.map((i) => i.id)).toEqual(["a", "b"])
  })

  it("byCreatedDesc returns a positive number when b is newer", () => {
    expect(byCreatedDesc(item("a", 1), item("b", 2))).toBeGreaterThan(0)
  })
})
