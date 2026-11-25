import type { StateCreator } from "zustand"
import type { ServiceSchedule } from "@/types/schedule"
import { createDefaultSchedule } from "@/types/schedule"
import { applyScheduleOp } from "./ops"
import type { ScheduleState } from "./types"

/**
 * Schedule-level CRUD: create / import / delete / rename / duplicate / activate,
 * plus the `getActiveSchedule` selector. Owns the `schedules` list and the
 * `activeScheduleId`. Item-level mutations live in the items slice; navigation
 * lives in the navigation slice. Content changes go through
 * {@link applyScheduleOp}; activation is navigation, not content.
 */
export type ScheduleCrudSlice = Pick<
  ScheduleState,
  | "schedules"
  | "activeScheduleId"
  | "createSchedule"
  | "importSchedule"
  | "deleteSchedule"
  | "renameSchedule"
  | "duplicateSchedule"
  | "setActiveSchedule"
  | "setDeviceExcludedForService"
  | "getActiveSchedule"
>

export const createScheduleCrudSlice: StateCreator<
  ScheduleState,
  [],
  [],
  ScheduleCrudSlice
> = (set, get) => ({
  schedules: [],
  activeScheduleId: null,

  createSchedule: (name) => {
    const schedule = createDefaultSchedule(name)
    set((s) => applyScheduleOp(s, { type: "addSchedule", schedule }))
    return schedule.id
  },

  importSchedule: (schedule) => {
    set((s) => applyScheduleOp(s, { type: "addSchedule", schedule }))
    return schedule.id
  },

  deleteSchedule: (id) =>
    set((s) => ({
      ...applyScheduleOp(s, { type: "deleteSchedule", scheduleId: id }),
      activeScheduleId: s.activeScheduleId === id ? null : s.activeScheduleId,
      activeItemIndex: s.activeScheduleId === id ? null : s.activeItemIndex,
    })),

  renameSchedule: (id, name) =>
    set((s) =>
      applyScheduleOp(s, {
        type: "renameSchedule",
        scheduleId: id,
        name,
        at: Date.now(),
      })
    ),

  duplicateSchedule: (id) => {
    const original = get().schedules.find((sc) => sc.id === id)
    if (!original) return
    // A copy is a different service, so per-service device exclusions don't
    // carry over to it.
    const { excludedDeviceIds: _excluded, ...rest } = original
    const dup: ServiceSchedule = {
      ...rest,
      id: crypto.randomUUID(),
      name: `${original.name} (Copy)`,
      items: original.items.map((item) => ({
        ...item,
        id: crypto.randomUUID(),
      })),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    set((s) => applyScheduleOp(s, { type: "addSchedule", schedule: dup }))
  },

  setActiveSchedule: (activeScheduleId) =>
    set({
      activeScheduleId,
      activeItemIndex: null,
      activeSlideIndex: null,
      selectedItemId: null,
    }),

  setDeviceExcludedForService: (scheduleId, deviceId, excluded) =>
    set((s) =>
      applyScheduleOp(s, {
        type: "setDeviceExcluded",
        scheduleId,
        deviceId,
        excluded,
      })
    ),

  getActiveSchedule: () => {
    const { schedules, activeScheduleId } = get()
    return schedules.find((sc) => sc.id === activeScheduleId)
  },
})
