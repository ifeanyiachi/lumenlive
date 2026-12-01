import type { KeyboardEvent } from "react"

import { isEditableTarget } from "@/lib/dom/is-editable-target"
import { useScheduleStore } from "@/stores/schedule-store"

/**
 * Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z and Ctrl/Cmd+Y while focus is in the schedule
 * panel. Text fields keep their own undo, and the editors (which bubble here
 * through their portals) handle their own keys first.
 */
export function handleUndoShortcut(e: KeyboardEvent, scheduleId: string) {
  if (e.defaultPrevented || isEditableTarget(e.target)) return
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return
  const key = e.key.toLowerCase()
  const redo = key === "y" || (key === "z" && e.shiftKey)
  if (key !== "z" && !redo) return
  e.preventDefault()
  const store = useScheduleStore.getState()
  if (redo) store.redo(scheduleId)
  else store.undo(scheduleId)
}
