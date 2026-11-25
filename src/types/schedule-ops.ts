import type { ScheduleItem, ServiceSchedule } from "./schedule"

/**
 * One change to schedule *content*, as plain serializable data. Every content
 * mutation in the schedule store is expressed as one of these and applied by
 * `lib/collab/ops.applyOp`, so the same change can later be sent to a
 * collaboration host, sequenced, and replayed on every machine.
 *
 * Items are addressed by id, never by index: an index is only meaningful
 * against one exact version of the list, while "before item X" still means the
 * right thing after someone else's edit has landed first. `beforeItemId: null`
 * means "at the end".
 *
 * `at` is the timestamp stamped into the schedule's `updatedAt`. It travels
 * with the op (rather than being read from the clock while applying) so
 * applying an op is deterministic on every machine.
 *
 * Navigation and live state (active schedule / item / slide, selection) are
 * deliberately not ops — they belong to live control, not schedule content.
 */
export type ScheduleOp =
  | { type: "addSchedule"; schedule: ServiceSchedule }
  | { type: "deleteSchedule"; scheduleId: string }
  | { type: "renameSchedule"; scheduleId: string; name: string; at: number }
  | {
      type: "setDeviceExcluded"
      scheduleId: string
      deviceId: string
      excluded: boolean
    }
  | { type: "appendItem"; scheduleId: string; item: ScheduleItem; at: number }
  | {
      type: "insertItem"
      scheduleId: string
      item: ScheduleItem
      beforeItemId: string | null
      at: number
    }
  | {
      type: "removeItems"
      scheduleId: string
      itemIds: string[]
      at: number
    }
  | {
      type: "updateItem"
      scheduleId: string
      itemId: string
      patch: Partial<ScheduleItem>
      at: number
    }
  | {
      type: "moveItem"
      scheduleId: string
      itemId: string
      beforeItemId: string | null
      at: number
    }

export type ScheduleOpType = ScheduleOp["type"]
