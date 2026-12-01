import type { ScheduleItem, ServiceSchedule } from "@/types/schedule"
import type { ScheduleOp } from "@/types/schedule-ops"

import { setExcludedForService } from "./policy"

/**
 * Applying schedule ops, and turning the store's index-based calls into
 * id-anchored ops.
 *
 * `applyOp` reproduces the schedule store's original mutations exactly
 * (proven by the parity test in `schedule-store.ops-parity.test.ts`): which
 * items get their `order` re-indexed, when `updatedAt` is bumped, and what
 * happens when an id isn't found. When an op changes nothing (unknown
 * schedule, unknown item to move) it returns the input array itself, so the
 * store can skip the write.
 */

/** Re-number `order` to match array position (new objects, like the store did). */
function reindex(items: ScheduleItem[]): ScheduleItem[] {
  return items.map((i, idx) => ({ ...i, order: idx }))
}

/** Replace one schedule by id; returns the input array if it isn't there. */
function updateSchedule(
  schedules: ServiceSchedule[],
  scheduleId: string,
  fn: (schedule: ServiceSchedule) => ServiceSchedule
): ServiceSchedule[] {
  const index = schedules.findIndex((sc) => sc.id === scheduleId)
  if (index < 0) return schedules
  const current = schedules[index]!
  const next = fn(current)
  if (next === current) return schedules
  const copy = schedules.slice()
  copy[index] = next
  return copy
}

/** Insert before `beforeItemId`, or at the end when it's null or not found. */
function insertBefore(
  items: ScheduleItem[],
  item: ScheduleItem,
  beforeItemId: string | null
): ScheduleItem[] {
  const at =
    beforeItemId === null ? -1 : items.findIndex((i) => i.id === beforeItemId)
  const copy = items.slice()
  copy.splice(at < 0 ? copy.length : at, 0, item)
  return copy
}

export function applyOp(
  schedules: ServiceSchedule[],
  op: ScheduleOp
): ServiceSchedule[] {
  switch (op.type) {
    case "addSchedule":
      return [...schedules, op.schedule]

    case "deleteSchedule":
      return schedules.some((sc) => sc.id === op.scheduleId)
        ? schedules.filter((sc) => sc.id !== op.scheduleId)
        : schedules

    case "renameSchedule":
      return updateSchedule(schedules, op.scheduleId, (sc) => ({
        ...sc,
        name: op.name,
        updatedAt: op.at,
      }))

    case "setDeviceExcluded":
      return updateSchedule(schedules, op.scheduleId, (sc) =>
        setExcludedForService(sc, op.deviceId, op.excluded)
      )

    case "appendItem":
      // Matches the original addItem: only the new item gets an `order`; the
      // existing items are left as they are.
      return updateSchedule(schedules, op.scheduleId, (sc) => ({
        ...sc,
        updatedAt: op.at,
        items: [...sc.items, { ...op.item, order: sc.items.length }],
      }))

    case "insertItem":
      return updateSchedule(schedules, op.scheduleId, (sc) => ({
        ...sc,
        updatedAt: op.at,
        items: reindex(insertBefore(sc.items, op.item, op.beforeItemId)),
      }))

    case "removeItems": {
      const ids = new Set(op.itemIds)
      return updateSchedule(schedules, op.scheduleId, (sc) => ({
        ...sc,
        updatedAt: op.at,
        items: reindex(sc.items.filter((i) => !ids.has(i.id))),
      }))
    }

    case "updateItem":
      return updateSchedule(schedules, op.scheduleId, (sc) => ({
        ...sc,
        updatedAt: op.at,
        items: sc.items.map((i) =>
          i.id === op.itemId ? ({ ...i, ...op.patch } as ScheduleItem) : i
        ),
      }))

    case "moveItem":
      return updateSchedule(schedules, op.scheduleId, (sc) => {
        const moved = sc.items.find((i) => i.id === op.itemId)
        // The item was removed before this move arrived: nothing to move.
        if (!moved) return sc
        const rest = sc.items.filter((i) => i.id !== op.itemId)
        return {
          ...sc,
          updatedAt: op.at,
          items: reindex(insertBefore(rest, moved, op.beforeItemId)),
        }
      })
  }
}

/**
 * One op equivalent to applying `a` then `b`, when they are steps of the same
 * continuous gesture: updates to the same item (patches merged, later fields
 * winning) or renames of the same schedule (the last name wins). `null` when
 * they don't combine. Used to send — and undo — a gesture as one change.
 */
export function coalesce(a: ScheduleOp, b: ScheduleOp): ScheduleOp | null {
  if (
    a.type === "updateItem" &&
    b.type === "updateItem" &&
    a.scheduleId === b.scheduleId &&
    a.itemId === b.itemId
  ) {
    return { ...b, patch: { ...a.patch, ...b.patch } }
  }
  if (
    a.type === "renameSchedule" &&
    b.type === "renameSchedule" &&
    a.scheduleId === b.scheduleId
  ) {
    return b
  }
  return null
}

/**
 * Where `Array.prototype.splice(index, …)` would start on a list of `length`:
 * fractions truncate, NaN is 0, negatives count from the end, and everything
 * clamps to `[0, length]`. The store's index-based API keeps exactly the
 * semantics it had when it called `splice` directly.
 */
export function spliceStart(length: number, index: number): number {
  const n = Math.trunc(index) || 0
  return n < 0 ? Math.max(length + n, 0) : Math.min(n, length)
}

/**
 * The anchor equivalent of `items.splice(index, 0, newItem)`: the id of the
 * item the new one lands in front of, or null for the end.
 */
export function insertAnchor(
  items: readonly ScheduleItem[],
  index: number
): string | null {
  return items[spliceStart(items.length, index)]?.id ?? null
}

/**
 * The anchored move equivalent of "splice the item out of `fromIndex`, then
 * splice it back in at `toIndex`" — the original reorder. Returns null when
 * `fromIndex` names no item (the original then inserted `undefined` into the
 * list; the anchored path treats it as a no-op instead).
 */
export function moveAnchor(
  items: readonly ScheduleItem[],
  fromIndex: number,
  toIndex: number
): { itemId: string; beforeItemId: string | null } | null {
  const from = spliceStart(items.length, fromIndex)
  const moved = items[from]
  if (!moved) return null
  const rest = items.filter((_, idx) => idx !== from)
  return {
    itemId: moved.id,
    beforeItemId: rest[spliceStart(rest.length, toIndex)]?.id ?? null,
  }
}
