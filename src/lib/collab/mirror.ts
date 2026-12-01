import type { ServiceSchedule } from "@/types/schedule"
import type { ScheduleOp } from "@/types/schedule-ops"

import { applyOp, coalesce } from "./ops"

/**
 * A collaborator's view of the shared schedule while it edits: the host's
 * last snapshot with the collaborator's own not-yet-acknowledged edits
 * replayed on top ("optimistic" edits — they show at once, before the host
 * has answered).
 *
 *  - Each edit is queued here, then sent with a `seq`.
 *  - Every snapshot says which `seq` the host has handled for this
 *    collaborator (`SessionSnapshot.acks`); those edits are already in the
 *    snapshot (or were refused), so they're dropped and the rest replayed.
 *  - A refused edit is dropped as soon as the host says so, and the view is
 *    rebuilt without it: that's the rollback.
 *
 * Continuous gestures (typing a label or the service name, dragging a slider,
 * panning media) fire an op per event. Consecutive ops of one gesture
 * (`ops.coalesce`) are merged while still unsent and go out once the gesture
 * pauses ({@link EDIT_COALESCE_MS}) or, for a long gesture, at least every
 * {@link EDIT_MAX_WAIT_MS}: one op per gesture, not per pointer event.
 */

/** Send a merged update this long after its last change. */
export const EDIT_COALESCE_MS = 250
/** ...but never hold one back longer than this. */
export const EDIT_MAX_WAIT_MS = 1000

export interface PendingEdit {
  /** Assigned when sent; `null` while still queued (and mergeable). */
  seq: number | null
  /** In the host's schedule-id space. */
  op: ScheduleOp
  /**
   * Shown before the host answers. Edits the host must approve first aren't:
   * they'd only flicker in and out again if declined.
   */
  optimistic: boolean
  queuedAt: number
  changedAt: number
}

/** Queue an edit, folding it into the previous one when it's the same gesture. */
export function queueEdit(
  pending: readonly PendingEdit[],
  op: ScheduleOp,
  optimistic: boolean,
  now: number
): PendingEdit[] {
  const last = pending[pending.length - 1]
  const merged =
    last && last.seq === null && last.optimistic === optimistic
      ? coalesce(last.op, op)
      : null
  if (last && merged) {
    return [...pending.slice(0, -1), { ...last, op: merged, changedAt: now }]
  }
  return [
    ...pending,
    { seq: null, op, optimistic, queuedAt: now, changedAt: now },
  ]
}

/**
 * How long until queued edits should go out: `null` when nothing is queued,
 * 0 for "now". Only a lone queued update or rename waits (the gesture may
 * still be going); any other edit ends the gesture, and everything goes out
 * at once.
 */
export function flushDelay(
  pending: readonly PendingEdit[],
  now: number
): number | null {
  const unsent = pending.filter((p) => p.seq === null)
  if (unsent.length === 0) return null
  const last = unsent[unsent.length - 1]!
  // Only an op a later one could still fold into is worth holding back.
  const mayGrow =
    last.op.type === "updateItem" || last.op.type === "renameSchedule"
  if (unsent.length > 1 || !mayGrow) return 0
  return Math.max(
    0,
    Math.min(
      EDIT_COALESCE_MS - (now - last.changedAt),
      EDIT_MAX_WAIT_MS - (now - last.queuedAt)
    )
  )
}

/** Give every queued edit a `seq`; returns what to send, in order. */
export function assignSeqs(
  pending: readonly PendingEdit[],
  nextSeq: number
): {
  pending: PendingEdit[]
  toSend: { seq: number; op: ScheduleOp }[]
  nextSeq: number
} {
  const toSend: { seq: number; op: ScheduleOp }[] = []
  const next = pending.map((p) => {
    if (p.seq !== null) return p
    const seq = nextSeq++
    toSend.push({ seq, op: p.op })
    return { ...p, seq }
  })
  return { pending: next, toSend, nextSeq }
}

/** Drop the edits the host has handled up to and including `ack`. */
export function acknowledge(
  pending: readonly PendingEdit[],
  ack: number | undefined
): PendingEdit[] {
  if (ack === undefined) return pending as PendingEdit[]
  return pending.filter((p) => p.seq === null || p.seq > ack)
}

/** Drop one sent edit (the host refused it, or sent it for approval). */
export function dropSeq(
  pending: readonly PendingEdit[],
  seq: number
): PendingEdit[] {
  return pending.filter((p) => p.seq !== seq)
}

/**
 * The host's schedule with this collaborator's optimistic edits replayed on
 * top. Adding an item whose id the snapshot already has is skipped, so an
 * edit that arrives in a snapshot just before its ack never shows twice.
 */
export function rebase(
  base: ServiceSchedule | null,
  pending: readonly PendingEdit[]
): ServiceSchedule | null {
  if (!base) return null
  let schedules = [base]
  for (const { op, optimistic } of pending) {
    if (!optimistic || op.type === "addSchedule") continue
    if (op.scheduleId !== base.id) continue
    if (
      (op.type === "appendItem" || op.type === "insertItem") &&
      schedules[0]!.items.some((i) => i.id === op.item.id)
    ) {
      continue
    }
    schedules = applyOp(schedules, op)
  }
  return schedules[0]!
}
