import type { ServiceSchedule } from "@/types/schedule"

/**
 * Merging a host's session schedule into a collaborator's own schedule list.
 *
 * The session schedule is added alongside the collaborator's schedules (never
 * replacing them), under an id derived from the host and the host's schedule
 * id, so it can't collide with a local schedule and rejoining updates the same
 * entry instead of adding a duplicate. While joined it is `following` (owned
 * by the host: replaced by every snapshot, local edits go to the host); on
 * leaving it becomes a `copied` local schedule that is no longer synced.
 */

export interface SessionHost {
  hostId: string
  hostName: string
}

export function sessionScheduleId(hostId: string, scheduleId: string): string {
  return `collab:${hostId}:${scheduleId}`
}

export function isFollowing(schedule: ServiceSchedule | undefined): boolean {
  return schedule?.collab?.state === "following"
}

/** Mark following schedules as copies. `hostId` null means every host's. */
export function detachSessionSchedules(
  schedules: ServiceSchedule[],
  hostId: string | null,
  now: number
): ServiceSchedule[] {
  let changed = false
  const next = schedules.map((sc) => {
    if (!isFollowing(sc) || (hostId !== null && sc.collab!.hostId !== hostId)) {
      return sc
    }
    changed = true
    return {
      ...sc,
      collab: { ...sc.collab!, state: "copied" as const, copiedAt: now },
    }
  })
  return changed ? next : schedules
}

/**
 * Schedules from outside a session (a restored backup) as they may enter the
 * list: one that was following when it was saved arrives as a copy, and none
 * may replace a schedule that is following a host right now (the host owns
 * it; the next snapshot would silently undo the restore anyway).
 */
export function restorableSchedules(
  existing: readonly ServiceSchedule[],
  incoming: ServiceSchedule[],
  now: number
): ServiceSchedule[] {
  const following = new Set(
    existing.filter((sc) => isFollowing(sc)).map((sc) => sc.id)
  )
  return detachSessionSchedules(incoming, null, now).filter(
    (sc) => !following.has(sc.id)
  )
}

/**
 * Apply one snapshot from `host`. Returns the new list and the id of the
 * session schedule (null when the host has no schedule open). If the host
 * switched to a different schedule, the one it left stays as a copy.
 */
export function mergeSessionSchedule(
  schedules: ServiceSchedule[],
  incoming: ServiceSchedule | null,
  host: SessionHost,
  now: number
): { schedules: ServiceSchedule[]; sessionScheduleId: string | null } {
  if (!incoming) {
    return {
      schedules: detachSessionSchedules(schedules, host.hostId, now),
      sessionScheduleId: null,
    }
  }
  const id = sessionScheduleId(host.hostId, incoming.id)
  // Host-only data never belongs on a collaborator's copy.
  const { excludedDeviceIds: _excluded, collab: _origin, ...content } = incoming
  const entry: ServiceSchedule = {
    ...content,
    id,
    collab: {
      hostId: host.hostId,
      hostName: host.hostName,
      state: "following",
    },
  }

  const others = detachSessionSchedules(
    schedules.filter((sc) => sc.id !== id),
    host.hostId,
    now
  )
  const index = schedules.findIndex((sc) => sc.id === id)
  if (index < 0) return { schedules: [...others, entry], sessionScheduleId: id }

  // Keep the entry where it was in the list.
  const byId = new Map(others.map((o) => [o.id, o]))
  const next = schedules.map((sc) =>
    sc.id === id ? entry : (byId.get(sc.id) ?? sc)
  )
  return { schedules: next, sessionScheduleId: id }
}
