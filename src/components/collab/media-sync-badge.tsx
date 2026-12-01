import { memo } from "react"
import { RefreshCwIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import { syncPercent } from "@/lib/collab/media"
import { cn } from "@/lib/utils"
import { useCollabEditStore } from "@/stores/collab-edit-store"
import { useCollabMediaStore } from "@/stores/collab-media-store"
import type { MediaSyncStatus } from "@/types/collab-session"

/**
 * A media item's file copying between machines: "Syncing 40%", "Waiting…",
 * "Too large"… Shows this machine's own fetch, or else the host's (from
 * presence), and nothing once the file is everywhere it needs to be.
 * A leaf selecting one asset's status, so progress updates re-render only
 * this badge.
 */
export const MediaSyncBadge = memo(function MediaSyncBadge({
  mediaAssetId,
  className,
}: {
  mediaAssetId: string
  className?: string
}) {
  const { t } = useTranslation("settings")
  const local = useCollabMediaStore((s) => s.status[mediaAssetId])
  const remote = useCollabEditStore((s) => s.presence?.media?.[mediaAssetId])
  const status: MediaSyncStatus | undefined =
    local && local.state !== "ready" ? local : remote
  if (!status || status.state === "ready") return null
  const problem =
    status.state === "failed" ||
    status.state === "too-large" ||
    status.state === "unavailable"
  return (
    <span
      className={cn(
        "flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-px text-[0.55rem] font-medium tabular-nums",
        problem
          ? "bg-destructive/15 text-destructive"
          : "bg-primary/15 text-foreground",
        className
      )}
      title={t("collaboration.media.hint")}
    >
      {!problem && (
        <RefreshCwIcon className="size-2.5 animate-spin" aria-hidden />
      )}
      {status.state === "syncing"
        ? t("collaboration.media.syncing", { percent: syncPercent(status) })
        : t(`collaboration.media.state.${status.state}`)}
    </span>
  )
})
