import * as ops from "@/lib/collab/ops"
import { isFollowing } from "@/lib/collab/merge"
import type { ScheduleOp } from "@/types/schedule-ops"
import type { ScheduleState } from "./types"

/**
 * The single place schedule *content* changes. Every content action in the
 * slices builds a {@link ScheduleOp} and runs it through here, inside the same
 * `set` as any selection/navigation bookkeeping, so subscribers never see the
 * schedules and the indices that point into them out of step.
 *
 * A schedule that is *following* a collaboration host is read-only here: ops
 * that target it change nothing. Its content only arrives from the host (the
 * collaboration session store writes it directly). When shared editing lands,
 * this is also where a local op is sent to the host instead.
 */
export function applyScheduleOp(
  state: ScheduleState,
  op: ScheduleOp
): Pick<ScheduleState, "schedules"> {
  if (
    op.type !== "addSchedule" &&
    isFollowing(state.schedules.find((sc) => sc.id === op.scheduleId))
  ) {
    return { schedules: state.schedules }
  }
  return { schedules: ops.applyOp(state.schedules, op) }
}
