import { describe, expect, it } from "vitest"

import type { ScheduleItem, ServiceSchedule } from "@/types/schedule"
import type { ScheduleOp } from "@/types/schedule-ops"

import { applyOp } from "./ops"
import {
  EMPTY_HISTORY,
  inverseOf,
  recordOp,
  redoStep,
  UNDO_LIMIT,
  UNDO_MERGE_MS,
  undoStep,
  type UndoHistory,
} from "./undo"

function item(id: string, order: number): ScheduleItem {
  return { id, type: "header", label: id, order }
}

function schedule(ids: string[]): ServiceSchedule {
  return {
    id: "s",
    name: "Sunday",
    createdAt: 0,
    updatedAt: 0,
    items: ids.map(item),
  }
}

/** A user session: apply local ops, recording each in the history. */
function session(start: ServiceSchedule[]) {
  let schedules = start
  let history: UndoHistory = EMPTY_HISTORY
  return {
    get schedules() {
      return schedules
    },
    get history() {
      return history
    },
    edit(op: ScheduleOp, now: number) {
      history = recordOp(history, schedules, op, now)
      schedules = applyOp(schedules, op)
    },
    /** Someone else's edit: applied, not recorded. */
    remote(op: ScheduleOp) {
      schedules = applyOp(schedules, op)
    },
    undo(now = 1e9) {
      const step = undoStep(history, schedules, now)
      if (!step) return false
      history = step.history
      for (const op of step.ops) schedules = applyOp(schedules, op)
      return true
    },
    redo(now = 1e9) {
      const step = redoStep(history, schedules, now)
      if (!step) return false
      history = step.history
      for (const op of step.ops) schedules = applyOp(schedules, op)
      return true
    },
  }
}

const items = (s: readonly ServiceSchedule[]) =>
  s[0]!.items.map(({ order: _order, ...rest }) => rest)

/** mulberry32 */
function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function randomOp(
  rand: () => number,
  sc: ServiceSchedule,
  n: number
): ScheduleOp {
  const pick = () => sc.items[Math.floor(rand() * sc.items.length)]
  const anchor = () => (rand() < 0.2 ? null : (pick()?.id ?? null))
  const kind = Math.floor(rand() * 6)
  const base = { scheduleId: "s", at: n }
  if (sc.items.length === 0 || kind === 0) {
    return { type: "appendItem", ...base, item: item(`n${n}`, 0) }
  }
  switch (kind) {
    case 1:
      return {
        type: "insertItem",
        ...base,
        item: item(`n${n}`, 0),
        beforeItemId: anchor(),
      }
    case 2: {
      const ids = sc.items.filter(() => rand() < 0.3).map((i) => i.id)
      return {
        type: "removeItems",
        ...base,
        itemIds: ids.length ? ids : [pick()!.id],
      }
    }
    case 3:
      return {
        type: "updateItem",
        ...base,
        itemId: pick()!.id,
        patch:
          rand() < 0.5
            ? { label: `L${n}` }
            : { notes: `N${n}`, label: `M${n}` },
      }
    case 4:
      return {
        type: "moveItem",
        ...base,
        itemId: pick()!.id,
        beforeItemId: anchor(),
      }
    default:
      return { type: "renameSchedule", ...base, name: `Name ${n}` }
  }
}

describe("inverseOf", () => {
  const start = [schedule(["a", "b", "c", "d"])]
  const roundTrip = (op: ScheduleOp) => {
    const inverse = inverseOf(start, op)!
    let s = applyOp(start, op)
    for (const inv of inverse) s = applyOp(s, inv)
    return s
  }

  it("restores removed items where they were, even non-adjacent ones", () => {
    const s = roundTrip({
      type: "removeItems",
      scheduleId: "s",
      itemIds: ["d", "b", "a"],
      at: 1,
    })
    expect(items(s)).toEqual(items(start))
  })

  it("moves an item back and restores updated fields (including absent ones)", () => {
    expect(
      items(
        roundTrip({
          type: "moveItem",
          scheduleId: "s",
          itemId: "a",
          beforeItemId: null,
          at: 1,
        })
      )
    ).toEqual(items(start))
    expect(
      items(
        roundTrip({
          type: "updateItem",
          scheduleId: "s",
          itemId: "b",
          patch: { label: "B!", notes: "new" },
          at: 1,
        })
      )
    ).toEqual(items(start))
  })

  it("has nothing to undo for no-op edits and schedule-level ops", () => {
    const noops: ScheduleOp[] = [
      { type: "removeItems", scheduleId: "s", itemIds: ["zz"], at: 1 },
      {
        type: "updateItem",
        scheduleId: "s",
        itemId: "a",
        patch: { label: "a" },
        at: 1,
      },
      {
        type: "updateItem",
        scheduleId: "s",
        itemId: "zz",
        patch: { label: "x" },
        at: 1,
      },
      {
        type: "moveItem",
        scheduleId: "s",
        itemId: "a",
        beforeItemId: "b",
        at: 1,
      },
      { type: "renameSchedule", scheduleId: "s", name: "Sunday", at: 1 },
      { type: "appendItem", scheduleId: "s", item: item("a", 0), at: 1 },
      { type: "appendItem", scheduleId: "nope", item: item("x", 0), at: 1 },
      { type: "deleteSchedule", scheduleId: "s" },
      { type: "addSchedule", schedule: schedule([]) },
      {
        type: "setDeviceExcluded",
        scheduleId: "s",
        deviceId: "d",
        excluded: true,
      },
    ]
    for (const op of noops)
      expect([op.type, inverseOf(start, op)]).toEqual([op.type, null])
  })
})

describe("undo / redo", () => {
  it("undoes everything back to the start and redoes back to the end (random)", () => {
    for (let seed = 1; seed <= 40; seed++) {
      const rand = rng(seed)
      const start = [schedule(["a", "b", "c", "d", "e"])]
      const s = session(start)
      // Far-apart timestamps: no merging, one entry per effective op.
      for (let n = 1; n <= 30; n++) {
        s.edit(randomOp(rand, s.schedules[0]!, n), n * 10_000)
      }
      const end = s.schedules
      while (s.undo()) {
        /* step back */
      }
      expect([seed, items(s.schedules), s.schedules[0]!.name]).toEqual([
        seed,
        items(start),
        "Sunday",
      ])
      while (s.redo()) {
        /* step forward */
      }
      expect([seed, items(s.schedules), s.schedules[0]!.name]).toEqual([
        seed,
        items(end),
        end[0]!.name,
      ])
    }
  })

  it("folds a burst of updates to one item into one step", () => {
    const s = session([schedule(["a"])])
    const type = (label: string, now: number) =>
      s.edit(
        {
          type: "updateItem",
          scheduleId: "s",
          itemId: "a",
          patch: { label },
          at: now,
        },
        now
      )
    type("H", 1000)
    type("He", 1000 + UNDO_MERGE_MS - 1)
    s.edit(
      {
        type: "updateItem",
        scheduleId: "s",
        itemId: "a",
        patch: { notes: "n" },
        at: 1400,
      },
      1400
    )
    type("Hey", 1400 + UNDO_MERGE_MS) // a pause: a new step
    expect(s.history.undo).toHaveLength(2)
    s.undo()
    expect(s.schedules[0]!.items[0]).toMatchObject({ label: "He", notes: "n" })
    s.undo()
    expect(items(s.schedules)).toEqual(items([schedule(["a"])]))
  })

  it("keeps other people's changes to other fields and items", () => {
    const s = session([schedule(["a", "b"])])
    s.edit(
      {
        type: "updateItem",
        scheduleId: "s",
        itemId: "a",
        patch: { label: "mine" },
        at: 1,
      },
      1
    )
    s.remote({
      type: "updateItem",
      scheduleId: "s",
      itemId: "a",
      patch: { notes: "theirs" },
      at: 2,
    })
    s.remote({ type: "removeItems", scheduleId: "s", itemIds: ["b"], at: 3 })
    s.undo()
    expect(s.schedules[0]!.items).toEqual([
      expect.objectContaining({ id: "a", label: "a", notes: "theirs" }),
    ])
  })

  it("is a no-op on an item someone else deleted", () => {
    const s = session([schedule(["a"])])
    s.edit(
      {
        type: "updateItem",
        scheduleId: "s",
        itemId: "a",
        patch: { label: "x" },
        at: 1,
      },
      1
    )
    s.remote({ type: "removeItems", scheduleId: "s", itemIds: ["a"], at: 2 })
    expect(s.undo()).toBe(true)
    expect(s.schedules[0]!.items).toEqual([])
    // Nothing to redo onto a missing item.
    expect(s.history.redo).toEqual([])
  })

  it("a new edit clears redo; history is capped", () => {
    const s = session([schedule([])])
    for (let n = 0; n < UNDO_LIMIT + 5; n++) {
      s.edit(
        { type: "appendItem", scheduleId: "s", item: item(`i${n}`, 0), at: n },
        n * 1000
      )
    }
    expect(s.history.undo).toHaveLength(UNDO_LIMIT)
    s.undo()
    expect(s.history.redo).toHaveLength(1)
    s.edit({ type: "renameSchedule", scheduleId: "s", name: "x", at: 1 }, 1e7)
    expect(s.history.redo).toEqual([])
  })

  it("returns null with nothing to undo or redo", () => {
    expect(undoStep(EMPTY_HISTORY, [], 0)).toBeNull()
    expect(redoStep(EMPTY_HISTORY, [], 0)).toBeNull()
  })
})

describe("renaming", () => {
  it("undoes a typed name in one step, back to the original", () => {
    const s = session([schedule(["a"])])
    for (const [name, now] of [
      ["E", 1000],
      ["Ev", 1100],
      ["Eve", 1200],
    ] as const) {
      s.edit({ type: "renameSchedule", scheduleId: "s", name, at: now }, now)
    }
    expect(s.history.undo).toHaveLength(1)
    s.undo()
    expect(s.schedules[0]!.name).toBe("Sunday")
    s.redo()
    expect(s.schedules[0]!.name).toBe("Eve")
  })
})
