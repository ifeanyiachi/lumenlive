import type { StateCreator } from "zustand"
import * as ops from "@/lib/collab/ops"
import { scheduleItemKey } from "@/types/schedule"
import { shouldDedupe } from "./internals"
import { applyScheduleOp, applyScheduleOps } from "./ops"
import type { ScheduleState } from "./types"

/**
 * Item-level CRUD within a schedule: add / insert / remove / clear / update /
 * reorder, plus selection, flash-highlight, and duplicate detection. Owns
 * `selectedItemId` and `highlightedId`. Content changes are id-anchored
 * {@link applyScheduleOp} ops; the index-based arguments these actions take
 * are converted to anchors here, with the same `splice` semantics as before.
 */
export type ItemsSlice = Pick<
  ScheduleState,
  | "selectedItemId"
  | "highlightedId"
  | "addItem"
  | "insertItemAt"
  | "removeItem"
  | "clearItems"
  | "updateItem"
  | "updateItems"
  | "reorderItem"
  | "setSelectedItem"
  | "flashItem"
  | "findDuplicate"
>

let flashTimer: ReturnType<typeof setTimeout> | null = null

export const createItemsSlice: StateCreator<
  ScheduleState,
  [],
  [],
  ItemsSlice
> = (set, get) => ({
  selectedItemId: null,
  highlightedId: null,

  addItem: (scheduleId, item, opts) => {
    if (shouldDedupe(opts)) {
      const existing = get().findDuplicate(scheduleId, item)
      if (existing) {
        get().flashItem(existing.id)
        return false
      }
    }
    set((s) =>
      applyScheduleOp(s, {
        type: "appendItem",
        scheduleId,
        item,
        at: Date.now(),
      })
    )
    return true
  },

  insertItemAt: (scheduleId, item, index, opts) => {
    if (shouldDedupe(opts)) {
      const existing = get().findDuplicate(scheduleId, item)
      if (existing) {
        get().flashItem(existing.id)
        return false
      }
    }
    set((s) => {
      const items = s.schedules.find((sc) => sc.id === scheduleId)?.items ?? []
      return applyScheduleOp(s, {
        type: "insertItem",
        scheduleId,
        item,
        beforeItemId: ops.insertAnchor(items, index),
        at: Date.now(),
      })
    })
    return true
  },

  removeItem: (scheduleId, itemId) =>
    set((s) => ({
      ...applyScheduleOp(s, {
        type: "removeItems",
        scheduleId,
        itemIds: [itemId],
        at: Date.now(),
      }),
      selectedItemId: s.selectedItemId === itemId ? null : s.selectedItemId,
    })),

  clearItems: (scheduleId, shouldRemove) =>
    set((s) => {
      const sc = s.schedules.find((x) => x.id === scheduleId)
      if (!sc) return {}
      const activeId =
        s.activeItemIndex !== null ? sc.items[s.activeItemIndex]?.id : null
      // The predicate is resolved to ids here, so the op itself stays plain
      // data that can travel to a collaboration host.
      const itemIds = sc.items
        .filter((i) => (shouldRemove ? shouldRemove(i) : true))
        .map((i) => i.id)
      const next = applyScheduleOp(s, {
        type: "removeItems",
        scheduleId,
        itemIds,
        at: Date.now(),
      })
      const items = next.schedules.find((x) => x.id === scheduleId)?.items ?? []
      const activeIdx =
        activeId != null ? items.findIndex((i) => i.id === activeId) : -1
      return {
        ...next,
        activeItemIndex: activeIdx >= 0 ? activeIdx : null,
        selectedItemId: items.some((i) => i.id === s.selectedItemId)
          ? s.selectedItemId
          : null,
      }
    }),

  updateItem: (scheduleId, itemId, updates) =>
    set((s) =>
      applyScheduleOp(s, {
        type: "updateItem",
        scheduleId,
        itemId,
        patch: updates,
        at: Date.now(),
      })
    ),

  updateItems: (scheduleId, updates) =>
    set((s) => {
      const at = Date.now()
      return applyScheduleOps(
        s,
        updates.map(({ itemId, patch }) => ({
          type: "updateItem" as const,
          scheduleId,
          itemId,
          patch,
          at,
        }))
      )
    }),

  reorderItem: (scheduleId, fromIndex, toIndex) =>
    set((s) => {
      const items = s.schedules.find((sc) => sc.id === scheduleId)?.items
      // An index that names no item used to splice `undefined` into the list;
      // the anchored move makes that a no-op instead.
      const move = items ? ops.moveAnchor(items, fromIndex, toIndex) : null
      if (!move) return {}
      return applyScheduleOp(s, {
        type: "moveItem",
        scheduleId,
        ...move,
        at: Date.now(),
      })
    }),

  setSelectedItem: (selectedItemId) => set({ selectedItemId }),

  flashItem: (id) => {
    if (flashTimer) clearTimeout(flashTimer)
    set({ highlightedId: id })
    flashTimer = setTimeout(() => set({ highlightedId: null }), 1500)
  },

  findDuplicate: (scheduleId, item) => {
    const key = scheduleItemKey(item)
    if (!key) return undefined
    const schedule = get().schedules.find((sc) => sc.id === scheduleId)
    return schedule?.items.find(
      (i) => i.id !== item.id && scheduleItemKey(i) === key
    )
  },
})
