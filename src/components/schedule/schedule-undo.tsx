import { Redo2Icon, Undo2Icon } from "lucide-react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import { useScheduleStore } from "@/stores/schedule-store"

/**
 * Undo / redo for the open schedule. Undo is per user: in a collaboration
 * session it only reverts this machine's own edits (see `lib/collab/undo`).
 */
export function ScheduleUndoButtons({ scheduleId }: { scheduleId: string }) {
  const { t } = useTranslation("schedule")
  const canUndo = useScheduleStore(
    (s) => (s.undoHistory[scheduleId]?.undo.length ?? 0) > 0
  )
  const canRedo = useScheduleStore(
    (s) => (s.undoHistory[scheduleId]?.redo.length ?? 0) > 0
  )
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={!canUndo}
        onClick={() => useScheduleStore.getState().undo(scheduleId)}
        title={t("panel.undo")}
        aria-label={t("panel.undo")}
      >
        <Undo2Icon className="size-3.5" />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={!canRedo}
        onClick={() => useScheduleStore.getState().redo(scheduleId)}
        title={t("panel.redo")}
        aria-label={t("panel.redo")}
      >
        <Redo2Icon className="size-3.5" />
      </Button>
    </>
  )
}
