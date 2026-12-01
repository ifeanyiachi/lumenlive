import { memo } from "react"
import { PencilIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import { initials } from "@/lib/collab/presence"
import { cn } from "@/lib/utils"
import { useCollabEditStore } from "@/stores/collab-edit-store"

/** Avatars shown before collapsing the rest into "+n". */
const MAX_AVATARS = 3

/**
 * Who else is on this schedule item: an "editing" chip for whoever holds its
 * edit lock, and small initials avatars for others who have it selected.
 * Renders nothing outside a collaboration session or when nobody's there.
 *
 * A leaf on purpose: it selects only this item's presence entry, whose object
 * identity only changes when what it shows does (`indexPresence`), so a
 * presence update re-renders just the affected rows, never the list.
 */
export const ItemPresence = memo(function ItemPresence({
  scheduleId,
  itemId,
  className,
}: {
  scheduleId: string | null
  itemId: string
  className?: string
}) {
  const { t } = useTranslation("settings")
  const entry = useCollabEditStore((s) =>
    s.sharedScheduleId !== null && s.sharedScheduleId === scheduleId
      ? s.presenceIndex[itemId]
      : undefined
  )
  if (!entry) return null
  const { viewers, lock } = entry
  const extra = viewers.length - MAX_AVATARS

  return (
    <span className={cn("flex shrink-0 items-center gap-0.5", className)}>
      {lock && (
        <span
          className="flex max-w-24 items-center gap-0.5 rounded-full bg-warning/15 px-1.5 py-px text-[0.55rem] font-medium text-warning-text"
          title={t("collaboration.presence.editing", {
            name: lock.holderName,
          })}
        >
          <PencilIcon className="size-2.5 shrink-0" aria-hidden />
          <span className="truncate">{lock.holderName}</span>
        </span>
      )}
      {viewers.slice(0, MAX_AVATARS).map((p) => (
        <span
          key={p.id}
          className={cn(
            "flex size-4 items-center justify-center rounded-full text-[0.5rem] font-semibold ring-1 ring-background",
            p.isHost
              ? "bg-primary text-primary-foreground"
              : "bg-muted text-foreground"
          )}
          title={t(
            p.isHost
              ? "collaboration.presence.hostViewing"
              : "collaboration.presence.viewing",
            { name: p.name }
          )}
        >
          {initials(p.name)}
        </span>
      ))}
      {extra > 0 && (
        <span
          className="text-[0.55rem] text-muted-foreground"
          title={viewers
            .slice(MAX_AVATARS)
            .map((p) => p.name)
            .join(", ")}
        >
          +{extra}
        </span>
      )}
    </span>
  )
})
