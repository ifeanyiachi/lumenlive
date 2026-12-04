import * as ops from "@/lib/collab/ops"
import * as undo from "@/lib/collab/undo"
import { isFollowing } from "@/lib/collab/merge"
import type { ServiceSchedule } from "@/types/schedule"
import type { ScheduleOp } from "@/types/schedule-ops"
import type { ScheduleState } from "./types"

/**
 * The single place schedule *content* changes. Every content action in the
 * slices builds a {@link ScheduleOp} and runs it through here, inside the same
 * `set` as any selection/navigation bookkeeping, so subscribers never see the
 * schedules and the indices that point into them out of step.
 *
 * Local edits are recorded in this user's undo history (`lib/collab/undo`).
 *
 * A schedule that is *following* a collaboration host belongs to the host:
 * an op on it goes to the {@link FollowingOpSink} the collaboration session
 * registers, which queues it for the host and says whether to show it now
 * (optimistically), not at all (it needs the host's approval first), or
 * refuse it. With no session (no sink), following schedules are read-only.
 */

/**
 * What to do locally with an op on a following schedule:
 *  - `apply`: queued for the host; show it now
 *  - `send`: queued for the host, but only shown once the host approves
 *  - `block`: refused here (the rules don't allow it); nothing is sent
 */
export type FollowingOpRoute = "apply" | "send" | "block"

export type FollowingOpSink = (op: ScheduleOp) => FollowingOpRoute

let followingSink: FollowingOpSink | null = null

/**
 * Register where ops on following schedules go. Returns a disposer that
 * removes it (only if it is still the registered one).
 *
 * The sink is called from inside a store update, synchronously: it must only
 * record the op and schedule its own async work, never touch this store.
 */
export function setFollowingOpSink(sink: FollowingOpSink): () => void {
  followingSink = sink
  return () => {
    if (followingSink === sink) followingSink = null
  }
}

function targetOf(state: ScheduleState, op: ScheduleOp) {
  return op.type === "addSchedule"
    ? undefined
    : state.schedules.find((sc) => sc.id === op.scheduleId)
}

function withHistory(
  state: ScheduleState,
  op: ScheduleOp
): ScheduleState["undoHistory"] {
  if (op.type === "deleteSchedule") {
    if (!(op.scheduleId in state.undoHistory)) return state.undoHistory
    const { [op.scheduleId]: _gone, ...rest } = state.undoHistory
    return rest
  }
  if (op.type === "addSchedule") return state.undoHistory
  const before = state.undoHistory[op.scheduleId] ?? undo.EMPTY_HISTORY
  const after = undo.recordOp(
    before,
    state.schedules,
    op,
    "at" in op ? op.at : 0
  )
  return after === before
    ? state.undoHistory
    : { ...state.undoHistory, [op.scheduleId]: after }
}

export function applyScheduleOp(
  state: ScheduleState,
  op: ScheduleOp,
  opts: { record?: boolean } = {}
): Pick<ScheduleState, "schedules" | "undoHistory"> {
  const unchanged = {
    schedules: state.schedules,
    undoHistory: state.undoHistory,
  }
  if (isFollowing(targetOf(state, op))) {
    const route = followingSink ? followingSink(op) : "block"
    if (route !== "apply") return unchanged
  }
  const schedules = ops.applyOp(state.schedules, op)
  if (schedules === state.schedules) return unchanged
  return {
    schedules,
    undoHistory:
      opts.record === false ? state.undoHistory : withHistory(state, op),
  }
}

/**
 * Apply several content ops on one schedule as a single store update and a
 * single undo step (see `undo.recordOps`) — instead of N `set`s, N subscriber
 * passes and N undo entries. A following schedule keeps the per-op path, so
 * each op is still routed to the host exactly as before.
 */
export function applyScheduleOps(
  state: ScheduleState,
  batch: readonly (ScheduleOp & { scheduleId: string })[]
): Pick<ScheduleState, "schedules" | "undoHistory"> {
  const unchanged = {
    schedules: state.schedules,
    undoHistory: state.undoHistory,
  }
  if (batch.length === 0) return unchanged
  const scheduleId = batch[0]!.scheduleId
  if (isFollowing(targetOf(state, batch[0]!))) {
    let next: ScheduleState = state
    for (const op of batch) next = { ...next, ...applyScheduleOp(next, op) }
    return { schedules: next.schedules, undoHistory: next.undoHistory }
  }
  let schedules = state.schedules
  for (const op of batch) schedules = ops.applyOp(schedules, op)
  if (schedules === state.schedules) return unchanged
  const before = state.undoHistory[scheduleId] ?? undo.EMPTY_HISTORY
  const after = undo.recordOps(
    before,
    state.schedules,
    batch,
    "at" in batch[0]! ? batch[0].at : 0
  )
  return {
    schedules,
    undoHistory:
      after === before
        ? state.undoHistory
        : { ...state.undoHistory, [scheduleId]: after },
  }
}

/**
 * After `schedules` changed under the active schedule, keep the live item
 * (and the selection) on the same *item*: an insert, removal or move by
 * someone else, or an undo, must not shift what's live onto a neighbour.
 */
export function followActiveItem(
  state: ScheduleState,
  schedules: ServiceSchedule[]
): Pick<ScheduleState, "activeItemIndex" | "selectedItemId"> {
  const before = state.schedules.find((sc) => sc.id === state.activeScheduleId)
  const after = schedules.find((sc) => sc.id === state.activeScheduleId)
  const activeId =
    state.activeItemIndex !== null
      ? before?.items[state.activeItemIndex]?.id
      : undefined
  const index =
    activeId !== undefined
      ? (after?.items.findIndex((i) => i.id === activeId) ?? -1)
      : -1
  const selectedStillThere =
    state.selectedItemId === null ||
    schedules.some((sc) => sc.items.some((i) => i.id === state.selectedItemId))
  return {
    activeItemIndex:
      state.activeItemIndex === null
        ? null
        : index >= 0
          ? index
          : activeId === undefined
            ? state.activeItemIndex
            : null,
    selectedItemId: selectedStillThere ? state.selectedItemId : null,
  }
}

/**
 * Apply an op that didn't come from this user — on the host, a
 * collaborator's edit the host accepted. Bypasses the sink and the undo
 * history (it isn't this user's to undo) and keeps the live item in place.
 */
export function applyExternalOp(
  state: ScheduleState,
  op: ScheduleOp
): Partial<ScheduleState> {
  const schedules = ops.applyOp(state.schedules, op)
  if (schedules === state.schedules) return {}
  return { schedules, ...followActiveItem(state, schedules) }
}
