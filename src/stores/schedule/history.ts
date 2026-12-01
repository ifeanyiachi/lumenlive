import type { StateCreator } from "zustand"
import * as undo from "@/lib/collab/undo"
import { applyScheduleOp, followActiveItem } from "./ops"
import type { ScheduleState } from "./types"

/**
 * Per-user undo/redo of schedule content edits, one history per schedule.
 * Steps are ops (see `lib/collab/undo`), so in a collaboration session undo
 * only reverts *your* changes, and the reverting ops travel to the host like
 * any other edit (through {@link applyScheduleOp}'s following sink). Not
 * persisted: history is for this sitting.
 *
 * An undo the host must approve (live, "I approve each change") isn't shown
 * until approved, and if declined that step is simply gone.
 */
export type HistorySlice = Pick<ScheduleState, "undoHistory" | "undo" | "redo">

type Step = typeof undo.undoStep

export const createHistorySlice: StateCreator<
  ScheduleState,
  [],
  [],
  HistorySlice
> = (set) => {
  const run = (scheduleId: string, step: Step): boolean => {
    let done = false
    set((s) => {
      const result = step(
        s.undoHistory[scheduleId] ?? undo.EMPTY_HISTORY,
        s.schedules,
        Date.now()
      )
      if (!result) return {}
      done = true
      let next: ScheduleState = s
      for (const op of result.ops) {
        next = { ...next, ...applyScheduleOp(next, op, { record: false }) }
      }
      return {
        schedules: next.schedules,
        ...followActiveItem(s, next.schedules),
        undoHistory: { ...s.undoHistory, [scheduleId]: result.history },
      }
    })
    return done
  }

  return {
    undoHistory: {},
    undo: (scheduleId) => run(scheduleId, undo.undoStep),
    redo: (scheduleId) => run(scheduleId, undo.redoStep),
  }
}
