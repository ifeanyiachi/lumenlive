import { describe, expect, it } from "vitest"
import { MAX_AMOUNT_SECONDS, parseAmount } from "./amount"

describe("parseAmount", () => {
  it.each([
    ["2:30", 150],
    ["0:45", 45],
    ["35:00", 2100],
    ["90:00", 5400],
    ["1:02:30", 3750],
    ["90s", 90],
    ["2m", 120],
    ["1h", 3600],
    ["2m30s", 150],
    ["1h 15m", 4500],
    ["30s 2m", 150],
    ["2.5m", 150],
    ["5 min", 300],
    ["30 sec", 30],
    ["10 minutes", 600],
    ["5", 300],
    ["2.5", 150],
    ["  2M  ", 120],
    ["+2m", 120],
    ["-90s", 90],
    ["−1:00", 60],
  ])("parses %j as %i seconds", (input, expected) => {
    expect(parseAmount(input)).toBe(expected)
  })

  it.each([
    "",
    "   ",
    "abc",
    "2x",
    "m",
    "2:",
    ":30",
    "2:60",
    "1:60:00",
    "1:2:3:4",
    "2m garbage",
    "0",
    "0:00",
    "0s",
    "1.2.3",
  ])("rejects %j", (input) => {
    expect(parseAmount(input)).toBeNull()
  })

  it("rejects amounts above one day", () => {
    expect(parseAmount("24h")).toBe(MAX_AMOUNT_SECONDS)
    expect(parseAmount("24h 1s")).toBeNull()
    expect(parseAmount("1441")).toBeNull()
  })

  it("rounds fractional units to whole seconds", () => {
    expect(parseAmount("0.01m")).toBe(1)
    expect(parseAmount("1.5s")).toBe(2)
  })
})
