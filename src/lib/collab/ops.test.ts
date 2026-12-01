import { describe, expect, it } from "vitest"

import type { ScheduleItem, ServiceSchedule } from "@/types/schedule"
import type { ScheduleOp } from "@/types/schedule-ops"

import { applyOp, coalesce, insertAnchor, moveAnchor, spliceStart } from "./ops"

function item(id: string, order = 0): ScheduleItem {
  return { id, type: "header", label: id, order }
}

function schedule(
  id: string,
  ids: string[],
  overrides: Partial<ServiceSchedule> = {}
): ServiceSchedule {
  return {
    id,
    name: id,
    createdAt: 0,
    updatedAt: 0,
    items: ids.map((i, idx) => item(i, idx)),
    ...overrides,
  }
}

const ids = (s: ServiceSchedule[], scheduleId = "a") =>
  s.find((sc) => sc.id === scheduleId)!.items.map((i) => i.id)
const orders = (s: ServiceSchedule[], scheduleId = "a") =>
  s.find((sc) => sc.id === scheduleId)!.items.map((i) => i.order)

describe("spliceStart", () => {
  it("matches Array.prototype.splice for every index on small lists", () => {
    for (let len = 0; len <= 5; len++) {
      for (const index of [
        -10,
        -6,
        -5,
        -1,
        -0.5,
        0,
        0.9,
        1,
        2.7,
        4,
        5,
        6,
        99,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
      ]) {
        const arr = Array.from({ length: len }, (_, i) => i)
        arr.splice(index, 0, -1)
        expect([len, index, spliceStart(len, index)]).toEqual([
          len,
          index,
          arr.indexOf(-1),
        ])
      }
    }
  })
})

describe("insertAnchor / moveAnchor", () => {
  const items = ["p", "q", "r", "s"].map((i) => item(i))

  it("anchors an insert before the item now at that index", () => {
    expect(insertAnchor(items, 0)).toBe("p")
    expect(insertAnchor(items, 2)).toBe("r")
    expect(insertAnchor(items, 4)).toBeNull()
    expect(insertAnchor(items, 99)).toBeNull()
    expect(insertAnchor(items, -1)).toBe("s")
    expect(insertAnchor([], 0)).toBeNull()
  })

  it("reproduces splice-out/splice-in for every valid from/to", () => {
    for (let from = -4; from < 4; from++) {
      for (let to = -6; to <= 6; to++) {
        const expected = items.map((i) => i.id)
        const [moved] = expected.splice(from, 1)
        expected.splice(to, 0, moved!)

        const move = moveAnchor(items, from, to)!
        const result = applyOp([schedule("a", ["p", "q", "r", "s"])], {
          type: "moveItem",
          scheduleId: "a",
          ...move,
          at: 1,
        })
        expect([from, to, ids(result)]).toEqual([from, to, expected])
      }
    }
  })

  it("returns null when the from index names no item", () => {
    expect(moveAnchor(items, 4, 0)).toBeNull()
    expect(moveAnchor([], 0, 0)).toBeNull()
  })
})

describe("applyOp", () => {
  const base = () => [schedule("a", ["x", "y", "z"]), schedule("b", ["m"])]

  it("appends with order = length and leaves other items untouched", () => {
    const start = [schedule("a", [], { items: [item("x", 5)] })]
    const next = applyOp(start, {
      type: "appendItem",
      scheduleId: "a",
      item: item("new", 42),
      at: 7,
    })
    expect(next[0]!.items).toEqual([item("x", 5), item("new", 1)])
    expect(next[0]!.items[0]).toBe(start[0]!.items[0])
    expect(next[0]!.updatedAt).toBe(7)
  })

  it("inserts before an anchor, or at the end when it is missing", () => {
    const before = applyOp(base(), {
      type: "insertItem",
      scheduleId: "a",
      item: item("new"),
      beforeItemId: "y",
      at: 1,
    })
    expect(ids(before)).toEqual(["x", "new", "y", "z"])
    expect(orders(before)).toEqual([0, 1, 2, 3])

    const gone = applyOp(base(), {
      type: "insertItem",
      scheduleId: "a",
      item: item("new"),
      beforeItemId: "deleted-meanwhile",
      at: 1,
    })
    expect(ids(gone)).toEqual(["x", "y", "z", "new"])
  })

  it("removes items by id and re-indexes", () => {
    const next = applyOp(base(), {
      type: "removeItems",
      scheduleId: "a",
      itemIds: ["x", "z", "not-there"],
      at: 3,
    })
    expect(ids(next)).toEqual(["y"])
    expect(orders(next)).toEqual([0])
    expect(next[0]!.updatedAt).toBe(3)
  })

  it("patches one item and bumps updatedAt even if the item is gone", () => {
    const next = applyOp(base(), {
      type: "updateItem",
      scheduleId: "a",
      itemId: "y",
      patch: { label: "Y!" },
      at: 9,
    })
    expect(next[0]!.items[1]!.label).toBe("Y!")
    const missing = applyOp(base(), {
      type: "updateItem",
      scheduleId: "a",
      itemId: "gone",
      patch: { label: "?" },
      at: 9,
    })
    expect(missing[0]!.updatedAt).toBe(9)
  })

  it("treats moving an item that no longer exists as a no-op", () => {
    const start = base()
    expect(
      applyOp(start, {
        type: "moveItem",
        scheduleId: "a",
        itemId: "gone",
        beforeItemId: null,
        at: 1,
      })
    ).toBe(start)
  })

  it("adds, renames and deletes schedules", () => {
    let s = applyOp(base(), {
      type: "addSchedule",
      schedule: schedule("c", []),
    })
    expect(s.map((sc) => sc.id)).toEqual(["a", "b", "c"])
    s = applyOp(s, {
      type: "renameSchedule",
      scheduleId: "c",
      name: "C",
      at: 4,
    })
    expect(s[2]).toMatchObject({ name: "C", updatedAt: 4 })
    s = applyOp(s, { type: "deleteSchedule", scheduleId: "b" })
    expect(s.map((sc) => sc.id)).toEqual(["a", "c"])
  })

  it("sets per-service device exclusions without bumping updatedAt", () => {
    const s = applyOp(base(), {
      type: "setDeviceExcluded",
      scheduleId: "a",
      deviceId: "dev",
      excluded: true,
    })
    expect(s[0]!.excludedDeviceIds).toEqual(["dev"])
    expect(s[0]!.updatedAt).toBe(0)
  })

  it("returns the input array for an unknown schedule, for every op", () => {
    const start = base()
    const ops: ScheduleOp[] = [
      { type: "deleteSchedule", scheduleId: "nope" },
      { type: "renameSchedule", scheduleId: "nope", name: "n", at: 1 },
      {
        type: "setDeviceExcluded",
        scheduleId: "nope",
        deviceId: "d",
        excluded: true,
      },
      { type: "appendItem", scheduleId: "nope", item: item("i"), at: 1 },
      {
        type: "insertItem",
        scheduleId: "nope",
        item: item("i"),
        beforeItemId: null,
        at: 1,
      },
      { type: "removeItems", scheduleId: "nope", itemIds: ["x"], at: 1 },
      {
        type: "updateItem",
        scheduleId: "nope",
        itemId: "x",
        patch: {},
        at: 1,
      },
      {
        type: "moveItem",
        scheduleId: "nope",
        itemId: "x",
        beforeItemId: null,
        at: 1,
      },
    ]
    for (const op of ops) expect(applyOp(start, op)).toBe(start)
  })

  it("never mutates its input", () => {
    const start = base()
    const frozen = structuredClone(start)
    applyOp(start, {
      type: "moveItem",
      scheduleId: "a",
      itemId: "x",
      beforeItemId: null,
      at: 1,
    })
    applyOp(start, {
      type: "removeItems",
      scheduleId: "a",
      itemIds: ["y"],
      at: 1,
    })
    applyOp(start, {
      type: "updateItem",
      scheduleId: "a",
      itemId: "z",
      patch: { label: "changed" },
      at: 1,
    })
    expect(start).toEqual(frozen)
  })

  it("produces ops that survive a JSON round trip unchanged", () => {
    // Ops will travel to a collaboration host as JSON; applying the
    // round-tripped op must give the same result as the original.
    const op = {
      type: "insertItem",
      scheduleId: "a",
      item: item("new"),
      beforeItemId: "y",
      at: 5,
    } as const
    expect(applyOp(base(), JSON.parse(JSON.stringify(op)))).toEqual(
      applyOp(base(), op)
    )
  })
})

describe("coalesce", () => {
  const update = (itemId: string, patch: object): ScheduleOp => ({
    type: "updateItem",
    scheduleId: "a",
    itemId,
    patch,
    at: 1,
  })
  const rename = (scheduleId: string, name: string): ScheduleOp => ({
    type: "renameSchedule",
    scheduleId,
    name,
    at: 1,
  })

  it("folds a gesture into one op equivalent to applying both", () => {
    const start = [schedule("a", ["x", "y"])]
    const pairs: [ScheduleOp, ScheduleOp][] = [
      [update("x", { label: "1", notes: "n" }), update("x", { label: "2" })],
      [rename("a", "Sun"), rename("a", "Sunday")],
    ]
    for (const [a, b] of pairs) {
      const merged = coalesce(a, b)!
      expect(applyOp(start, merged)).toEqual(applyOp(applyOp(start, a), b))
    }
  })

  it("leaves unrelated ops apart", () => {
    expect(coalesce(update("x", {}), update("y", {}))).toBeNull()
    expect(coalesce(rename("a", "x"), rename("b", "y"))).toBeNull()
    expect(coalesce(update("x", {}), rename("a", "y"))).toBeNull()
    expect(
      coalesce(
        {
          type: "moveItem",
          scheduleId: "a",
          itemId: "x",
          beforeItemId: null,
          at: 1,
        },
        {
          type: "moveItem",
          scheduleId: "a",
          itemId: "x",
          beforeItemId: null,
          at: 2,
        }
      )
    ).toBeNull()
  })
})
