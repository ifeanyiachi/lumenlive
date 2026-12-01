import { describe, expect, it } from "vitest"

import type { ItemLock } from "@/types/collab-session"
import type { ServiceSchedule } from "@/types/schedule"

import {
  expireLocks,
  LOCK_TTL_MS,
  lockConflict,
  lockFor,
  pruneLocks,
  refreshHolder,
  releaseHolder,
  setEditing,
} from "./locks"

const ada = { id: "ada", name: "Ada" }
const ben = { id: "ben", name: "Ben" }
const host = { id: "host", name: "Host" }

const holders = (locks: ItemLock[]) =>
  Object.fromEntries(locks.map((l) => [l.itemId, l.holderId]))

describe("setEditing", () => {
  it("grants a free item and keeps one lock per holder", () => {
    let r = setEditing([], ada, "a", 1)
    expect(r.granted).toBe(true)
    expect(r.locks).toEqual([
      {
        itemId: "a",
        holderId: "ada",
        holderName: "Ada",
        since: 1,
        refreshedAt: 1,
      },
    ])
    // Opening another item moves the lock.
    r = setEditing(r.locks, ada, "b", 2)
    expect(holders(r.locks)).toEqual({ b: "ada" })
  })

  it("refreshes the holder's own lock without resetting `since`", () => {
    const first = setEditing([], ada, "a", 1).locks
    const again = setEditing(first, ada, "a", 9).locks
    expect(lockFor(again, "a")).toMatchObject({ since: 1, refreshedAt: 9 })
  })

  it("refuses an item someone else holds, releasing the asker's old lock", () => {
    let locks = setEditing([], ada, "a", 1).locks
    locks = setEditing(locks, ben, "b", 1).locks
    const r = setEditing(locks, ben, "a", 2)
    expect(r.granted).toBe(false)
    expect(holders(r.locks)).toEqual({ a: "ada" })
  })

  it("hands the lock over on takeOver", () => {
    const locks = setEditing([], ada, "a", 1).locks
    const r = setEditing(locks, host, "a", 5, { takeOver: true })
    expect(r.granted).toBe(true)
    expect(lockFor(r.locks, "a")).toMatchObject({
      holderId: "host",
      since: 5,
    })
    expect(r.locks).toHaveLength(1)
  })

  it("closing the editor releases the lock; no-op when there was none", () => {
    const locks = setEditing([], ada, "a", 1).locks
    expect(setEditing(locks, ada, null, 2).locks).toEqual([])
    const none: ItemLock[] = []
    expect(setEditing(none, ada, null, 2).locks).toBe(none)
  })
})

describe("refresh / release / expire / prune", () => {
  const locks = [
    ...setEditing([], ada, "a", 0).locks,
    ...setEditing([], host, "h", 0).locks,
  ]

  it("refreshes only the holder's locks, same array when unchanged", () => {
    const next = refreshHolder(locks, "ada", 10)
    expect(lockFor(next, "a")!.refreshedAt).toBe(10)
    expect(lockFor(next, "h")!.refreshedAt).toBe(0)
    expect(refreshHolder(locks, "nobody", 10)).toBe(locks)
  })

  it("releases a holder's locks", () => {
    expect(holders(releaseHolder(locks, "ada"))).toEqual({ h: "host" })
    expect(releaseHolder(locks, "nobody")).toBe(locks)
  })

  it("expires quiet holders but never the kept one", () => {
    expect(expireLocks(locks, LOCK_TTL_MS - 1)).toBe(locks)
    expect(
      holders(expireLocks(locks, LOCK_TTL_MS, LOCK_TTL_MS, "host"))
    ).toEqual({ h: "host" })
  })

  it("prunes locks on items that left the schedule", () => {
    const sc: ServiceSchedule = {
      id: "s",
      name: "s",
      createdAt: 0,
      updatedAt: 0,
      items: [{ id: "a", type: "header", label: "A", order: 0 }],
    }
    expect(holders(pruneLocks(locks, sc))).toEqual({ a: "ada" })
    expect(pruneLocks(locks, undefined)).toEqual([])
    expect(
      pruneLocks(locks, {
        ...sc,
        items: [...sc.items, { id: "h", type: "header", label: "H", order: 1 }],
      })
    ).toBe(locks)
  })
})

describe("lockConflict", () => {
  const locks = setEditing([], ada, "a", 0).locks

  it("finds someone else's lock on a touched item", () => {
    expect(lockConflict(locks, ["x", "a"], "ben")?.holderName).toBe("Ada")
  })

  it("ignores the sender's own locks and untouched items", () => {
    expect(lockConflict(locks, ["a"], "ada")).toBeNull()
    expect(lockConflict(locks, ["b"], "ben")).toBeNull()
    expect(lockConflict(locks, [], "ben")).toBeNull()
  })
})
