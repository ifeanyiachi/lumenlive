import { describe, expect, it } from "vitest"
import { checkAll, checkRange, toggleChecked } from "./check-selection"

const visible = ["a", "b", "c", "d", "e"]

describe("toggleChecked", () => {
  it("checks an unchecked id", () => {
    expect(toggleChecked(["a"], "c")).toEqual(["a", "c"])
  })

  it("unchecks a checked id", () => {
    expect(toggleChecked(["a", "c"], "a")).toEqual(["c"])
  })
})

describe("checkRange", () => {
  it("checks forward from the anchor to the target, inclusive", () => {
    expect(checkRange([], visible, "b", "d")).toEqual(["b", "c", "d"])
  })

  it("checks backward from the anchor to the target", () => {
    expect(checkRange([], visible, "d", "a")).toEqual(["a", "b", "c", "d"])
  })

  it("adds to the existing checked set without duplicates", () => {
    expect(checkRange(["e", "c"], visible, "b", "d")?.sort()).toEqual([
      "b",
      "c",
      "d",
      "e",
    ])
  })

  it("checks only the target when there is no anchor", () => {
    expect(checkRange([], visible, null, "c")).toEqual(["c"])
  })

  it("checks only the target when the anchor is filtered out of view", () => {
    expect(checkRange([], visible, "zz", "c")).toEqual(["c"])
  })

  it("returns null when the target isn't visible", () => {
    expect(checkRange(["a"], visible, "a", "zz")).toBeNull()
  })
})

describe("checkAll", () => {
  it("adds every visible id, keeping hidden checked ones", () => {
    expect(checkAll(["x", "b"], visible).sort()).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
      "x",
    ])
  })
})
