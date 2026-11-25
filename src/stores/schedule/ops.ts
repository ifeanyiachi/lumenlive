import * as ops from "@/lib/collab/ops"
import type { ScheduleOp } from "@/types/schedule-ops"
import type { ScheduleState } from "./types"

/**
 * The single place schedule *content* changes. Every content action in the
 * slices builds a {@link ScheduleOp} and runs it through here, inside the same
 * `set` as any selection/navigation bookkeeping, so subscribers never see the
 * schedules and the indices that point into them out of step.
 *
 * When collaboration lands, this is where an op is also sent to the host (and
 * where ops from the host are applied), without touching the slices.
 */
export function applyScheduleOp(
  state: ScheduleState,
  op: ScheduleOp
): Pick<ScheduleState, "schedules"> {
  return { schedules: ops.applyOp(state.schedules, op) }
}
