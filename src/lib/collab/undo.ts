import type { ScheduleItem, ServiceSchedule } from "@/types/schedule"
import type { ScheduleOp } from "@/types/schedule-ops"

import { applyOp, coalesce } from "./ops"
import { stampOp } from "./remote-ops"

/**
 * Per-user undo for schedule edits, built on ops rather than snapshots. Each
 * person undoes only their own changes: undoing applies the *inverse* of
 * their op — another op — which on a collaborator travels to the host like
 * any edit. Restoring a whole-schedule snapshot instead would wipe out what
 * everyone else did in the meantime.
 *
 * The inverse is computed against the schedules the op applied to, and is
 * recomputed each time an entry moves between the undo and redo stacks, so it
 * always describes "put back what I changed" against the current state. Where
 * someone else has since changed the same field, undo restores yours
 * (last-writer-wins per field, as for any edit). Where the item is gone, the
 * inverse is a no-op.
 *
 * Only item edits and renames are undoable. Creating/deleting schedules and
 * device exclusions are not schedule *content* and don't enter the history.
 */

/** Same cap as the editor histories (`presentation-store`). */
export const UNDO_LIMIT = 50

/**
 * Consecutive steps of one gesture (`ops.coalesce`: updates to the same item,
 * renames of the same schedule) closer together than this are one undo step
 * — a slider drag or a typed word, not one step per event. Matches
 * `UNDO_DEBOUNCE_MS` in the presentation and broadcast stores.
 */
export const UNDO_MERGE_MS = 300

export interface UndoEntry {
  /** Ops to apply to (re)do the change. */
  forward: ScheduleOp[]
  /** Ops that undo it, valid against the state right after `forward`. */
  inverse: ScheduleOp[]
  /** Unix ms of the last op folded into this entry (for merging; 0 = never). */
  at: number
}

export interface UndoHistory {
  undo: UndoEntry[]
  redo: UndoEntry[]
}

export const EMPTY_HISTORY: UndoHistory = { undo: [], redo: [] }

function findSchedule(
  schedules: readonly ServiceSchedule[],
  scheduleId: string
): ServiceSchedule | undefined {
  return schedules.find((sc) => sc.id === scheduleId)
}

/** Re-insert removed items where they were, last first so anchors exist. */
function reinsertOps(
  schedule: ServiceSchedule,
  itemIds: readonly string[],
  at: number
): ScheduleOp[] {
  const removing = new Set(itemIds)
  const items = schedule.items
  const out: ScheduleOp[] = []
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if (!removing.has(item.id)) continue
    out.push({
      type: "insertItem",
      scheduleId: schedule.id,
      item,
      beforeItemId: items[i + 1]?.id ?? null,
      at,
    })
  }
  return out
}

/**
 * The ops that undo `op`, computed against `schedules` as they were *before*
 * it applied. `null` when the op isn't undoable or changes nothing.
 */
export function inverseOf(
  schedules: readonly ServiceSchedule[],
  op: ScheduleOp
): ScheduleOp[] | null {
  if (op.type === "addSchedule") return null
  const schedule = findSchedule(schedules, op.scheduleId)
  if (!schedule) return null
  const at = "at" in op ? op.at : 0
  switch (op.type) {
    case "deleteSchedule":
    case "setDeviceExcluded":
      return null

    case "appendItem":
    case "insertItem":
      // Adding an id that already exists isn't something to undo by removal.
      if (schedule.items.some((i) => i.id === op.item.id)) return null
      return [
        {
          type: "removeItems",
          scheduleId: schedule.id,
          itemIds: [op.item.id],
          at,
        },
      ]

    case "removeItems": {
      const ops = reinsertOps(schedule, op.itemIds, at)
      return ops.length > 0 ? ops : null
    }

    case "updateItem": {
      const item = schedule.items.find((i) => i.id === op.itemId)
      if (!item) return null
      const before: Record<string, unknown> = {}
      let changed = false
      for (const key of Object.keys(op.patch)) {
        const old = (item as unknown as Record<string, unknown>)[key]
        before[key] = old
        if (old !== (op.patch as Record<string, unknown>)[key]) changed = true
      }
      if (!changed) return null
      return [
        {
          type: "updateItem",
          scheduleId: schedule.id,
          itemId: op.itemId,
          patch: before as Partial<ScheduleItem>,
          at,
        },
      ]
    }

    case "moveItem": {
      const index = schedule.items.findIndex((i) => i.id === op.itemId)
      if (index < 0) return null
      const originalNext = schedule.items[index + 1]?.id ?? null
      if (originalNext === op.beforeItemId) return null
      return [
        {
          type: "moveItem",
          scheduleId: schedule.id,
          itemId: op.itemId,
          beforeItemId: originalNext,
          at,
        },
      ]
    }

    case "renameSchedule":
      if (schedule.name === op.name) return null
      return [
        {
          type: "renameSchedule",
          scheduleId: schedule.id,
          name: schedule.name,
          at,
        },
      ]
  }
}

/**
 * Apply `ops` in order (in imagination) and collect what undoes all of them:
 * each op's inverse against the state it met, in reverse order.
 */
export function invertAll(
  schedules: readonly ServiceSchedule[],
  ops: readonly ScheduleOp[]
): ScheduleOp[] {
  let state = schedules as ServiceSchedule[]
  const inverses: ScheduleOp[][] = []
  for (const op of ops) {
    const inverse = inverseOf(state, op)
    if (inverse) inverses.push(inverse)
    state = applyOp(state, op)
  }
  return inverses.reverse().flat()
}

/**
 * Record a local op the user just made. `before` is the schedules list the op
 * applied to. Clears the redo stack (a new change forks history).
 */
export function recordOp(
  history: UndoHistory,
  before: readonly ServiceSchedule[],
  op: ScheduleOp,
  now: number
): UndoHistory {
  const inverse = inverseOf(before, op)
  if (!inverse) return history
  const last = history.undo[history.undo.length - 1]
  const forward =
    last && last.forward.length === 1 && now - last.at < UNDO_MERGE_MS
      ? coalesce(last.forward[0]!, op)
      : null
  if (last && forward) {
    // Undoing the merged step must restore what was there before the
    // gesture began: fields first touched now contribute their current
    // (= original) value, everything else keeps the earlier inverse. For a
    // rename, the earlier inverse already holds the original name.
    const prevInverse = last.inverse[0]!
    const newInverse = inverse[0]!
    const mergedInverse =
      prevInverse.type === "updateItem" && newInverse.type === "updateItem"
        ? {
            ...prevInverse,
            patch: { ...newInverse.patch, ...prevInverse.patch },
          }
        : prevInverse
    const merged: UndoEntry = {
      forward: [forward],
      inverse: [mergedInverse],
      at: now,
    }
    return { undo: [...history.undo.slice(0, -1), merged], redo: [] }
  }
  const undo = [...history.undo, { forward: [op], inverse, at: now }]
  return {
    undo: undo.length > UNDO_LIMIT ? undo.slice(-UNDO_LIMIT) : undo,
    redo: [],
  }
}

/**
 * Record several local ops made as one action (e.g. "apply this fit to every
 * media item") as a single undo step. Never merged with the previous entry.
 * `before` is the schedules list the first op applied to.
 */
export function recordOps(
  history: UndoHistory,
  before: readonly ServiceSchedule[],
  ops: readonly ScheduleOp[],
  now: number
): UndoHistory {
  if (ops.length === 1) return recordOp(history, before, ops[0]!, now)
  const inverse = invertAll(before, ops)
  if (inverse.length === 0) return history
  const undo = [...history.undo, { forward: [...ops], inverse, at: now }]
  return {
    undo: undo.length > UNDO_LIMIT ? undo.slice(-UNDO_LIMIT) : undo,
    redo: [],
  }
}

/**
 * Take one step back. Returns the ops to apply (stamped `now`) and the new
 * history, or null when there's nothing to undo. `schedules` is the current
 * state; the redo entry is computed against it.
 */
export function undoStep(
  history: UndoHistory,
  schedules: readonly ServiceSchedule[],
  now: number
): { ops: ScheduleOp[]; history: UndoHistory } | null {
  const entry = history.undo[history.undo.length - 1]
  if (!entry) return null
  const ops = entry.inverse.map((op) => stampOp(op, now))
  const redo: UndoEntry = {
    forward: invertAll(schedules, ops),
    inverse: ops,
    at: now,
  }
  return {
    ops,
    history: {
      undo: history.undo.slice(0, -1),
      redo:
        redo.forward.length > 0
          ? [...history.redo, redo].slice(-UNDO_LIMIT)
          : history.redo,
    },
  }
}

/** Take one step forward again; the mirror of {@link undoStep}. */
export function redoStep(
  history: UndoHistory,
  schedules: readonly ServiceSchedule[],
  now: number
): { ops: ScheduleOp[]; history: UndoHistory } | null {
  const entry = history.redo[history.redo.length - 1]
  if (!entry) return null
  const ops = entry.forward.map((op) => stampOp(op, now))
  const undo: UndoEntry = {
    forward: ops,
    inverse: invertAll(schedules, ops),
    // Never merge a fresh edit into a redone step.
    at: 0,
  }
  return {
    ops,
    history: {
      undo:
        undo.inverse.length > 0
          ? [...history.undo, undo].slice(-UNDO_LIMIT)
          : history.undo,
      redo: history.redo.slice(0, -1),
    },
  }
}
