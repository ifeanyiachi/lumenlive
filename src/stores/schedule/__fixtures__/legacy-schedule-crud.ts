/**
 * FROZEN COPY of the schedule store slice as it was before content changes
 * were routed through ops (collaboration phase 2). Used only by
 * `schedule-store.ops-parity.test.ts` to prove the op-based slice produces the
 * same state. Do not edit; delete together with that test once it has served
 * its purpose.
 */
import type { StateCreator } from "zustand"
import type { ServiceSchedule } from "@/types/schedule"
import { createDefaultSchedule } from "@/types/schedule"
import * as collab from "@/lib/collab"
import type { ScheduleState } from "../types"

/**
 * Schedule-level CRUD: create / import / delete / rename / duplicate / activate,
 * plus the `getActiveSchedule` selector. Owns the `schedules` list and the
 * `activeScheduleId`. Item-level mutations live in the items slice; navigation
 * lives in the navigation slice.
 */
type ScheduleCrudSlice = Pick<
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

export const createLegacyScheduleCrudSlice: StateCreator<
  ScheduleState,
  [],
  [],
  ScheduleCrudSlice
> = (set, get) => ({
  schedules: [],
  activeScheduleId: null,

  createSchedule: (name) => {
    const schedule = createDefaultSchedule(name)
    set((s) => ({ schedules: [...s.schedules, schedule] }))
    return schedule.id
  },

  importSchedule: (schedule) => {
    set((s) => ({ schedules: [...s.schedules, schedule] }))
    return schedule.id
  },

  deleteSchedule: (id) =>
    set((s) => ({
      schedules: s.schedules.filter((sc) => sc.id !== id),
      activeScheduleId: s.activeScheduleId === id ? null : s.activeScheduleId,
      activeItemIndex: s.activeScheduleId === id ? null : s.activeItemIndex,
    })),

  renameSchedule: (id, name) =>
    set((s) => ({
      schedules: s.schedules.map((sc) =>
        sc.id === id ? { ...sc, name, updatedAt: Date.now() } : sc
      ),
    })),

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
    set((s) => ({ schedules: [...s.schedules, dup] }))
  },

  setActiveSchedule: (activeScheduleId) =>
    set({
      activeScheduleId,
      activeItemIndex: null,
      activeSlideIndex: null,
      selectedItemId: null,
    }),

  setDeviceExcludedForService: (scheduleId, deviceId, excluded) =>
    set((s) => {
      let changed = false
      const schedules = s.schedules.map((sc) => {
        if (sc.id !== scheduleId) return sc
        const next = collab.setExcludedForService(sc, deviceId, excluded)
        if (next !== sc) changed = true
        return next
      })
      return changed ? { schedules } : s
    }),

  getActiveSchedule: () => {
    const { schedules, activeScheduleId } = get()
    return schedules.find((sc) => sc.id === activeScheduleId)
  },
})
