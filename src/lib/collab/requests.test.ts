import { describe, expect, it } from "vitest"

import { nextExpiry, takeExpired, takeForConn, takeRequest } from "./requests"

const req = (requestId: string, connId: string, expiresAt: number) => ({
  requestId,
  connId,
  expiresAt,
})

const pending = [
  req("r1", "c1", 100),
  req("r2", "c2", 50),
  req("r3", "c1", 200),
]

describe("approval requests", () => {
  it("takes one request out, exactly once", () => {
    const first = takeRequest(pending, "r2")
    expect(first.request?.requestId).toBe("r2")
    expect(first.rest.map((r) => r.requestId)).toEqual(["r1", "r3"])
    const again = takeRequest(first.rest, "r2")
    expect(again.request).toBeUndefined()
    expect(again.rest).toBe(first.rest)
  })

  it("takes out the expired ones", () => {
    expect(takeExpired(pending, 49).expired).toEqual([])
    expect(takeExpired(pending, 49).rest).toBe(pending)
    const { expired, rest } = takeExpired(pending, 100)
    expect(expired.map((r) => r.requestId)).toEqual(["r1", "r2"])
    expect(rest.map((r) => r.requestId)).toEqual(["r3"])
  })

  it("takes out a departed connection's requests", () => {
    const { taken, rest } = takeForConn(pending, "c1")
    expect(taken.map((r) => r.requestId)).toEqual(["r1", "r3"])
    expect(rest.map((r) => r.requestId)).toEqual(["r2"])
    expect(takeForConn(pending, "nobody").rest).toBe(pending)
  })

  it("knows when the next one expires", () => {
    expect(nextExpiry([], 0)).toBeNull()
    expect(nextExpiry(pending, 10)).toBe(40)
    expect(nextExpiry(pending, 60)).toBe(0)
  })
})
