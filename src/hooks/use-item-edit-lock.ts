import { useEffect } from "react"

import { lockHolderName, useCollabEditStore } from "@/stores/collab-edit-store"

/**
 * The soft edit lock for an item editor. While the editor is open
 * (`itemId` non-null) this machine asks for the item's lock; it's released on
 * close or unmount. Outside a collaboration session this does nothing and
 * the editor is never read-only.
 */
export function useItemEditLock(scheduleId: string, itemId: string | null) {
  useEffect(() => {
    if (!itemId || !scheduleId) return
    const { setEditing } = useCollabEditStore.getState()
    setEditing(scheduleId, itemId)
    return () => setEditing(scheduleId, null)
  }, [scheduleId, itemId])

  const holderName = useCollabEditStore((s) =>
    itemId ? lockHolderName(s, scheduleId, itemId) : null
  )
  const canTakeOver = useCollabEditStore((s) => s.canTakeOver)
  return {
    /** Someone else has this item open; edit controls should be read-only. */
    holderName,
    readOnly: holderName !== null,
    canTakeOver,
    takeOver: () => {
      if (itemId) {
        useCollabEditStore
          .getState()
          .setEditing(scheduleId, itemId, { takeOver: true })
      }
    },
  }
}
