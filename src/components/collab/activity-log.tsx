import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { useCollabLiveStore } from "@/stores/collab-live-store"
import type { ActivityOutcome } from "@/types/collab-session"

import { liveSummaryText } from "./live-text"

/** Most recent entries shown; the log itself keeps `ACTIVITY_LIMIT`. */
const SHOWN = 100

const OUTCOME_TONE: Record<ActivityOutcome, string> = {
  applied: "text-success-text",
  urgent: "text-warning-text",
  approved: "text-success-text",
  declined: "text-muted-foreground",
  "timed-out": "text-muted-foreground",
  superseded: "text-muted-foreground",
  refused: "text-muted-foreground",
  undone: "text-muted-foreground",
}

/**
 * Host: what volunteers put on screen this session — who, what, and how it
 * ended — newest first, with Undo on the last push while it can still be
 * undone.
 */
export function ActivityLog() {
  const { t, i18n } = useTranslation("settings")
  const activity = useCollabLiveStore((s) => s.activity)
  const undoableId = useCollabLiveStore((s) => s.lastPush?.entryId ?? null)

  if (activity.length === 0) {
    return (
      <p className="text-[0.625rem] text-muted-foreground">
        {t("collaboration.activity.empty")}
      </p>
    )
  }
  const time = new Intl.DateTimeFormat(i18n.language, { timeStyle: "medium" })
  return (
    <ol className="flex max-h-72 flex-col gap-1 overflow-y-auto rounded-md border p-2">
      {activity
        .slice(-SHOWN)
        .reverse()
        .map((entry) => (
          <li
            key={entry.id}
            className="flex items-center gap-2 text-[0.625rem] leading-relaxed"
          >
            <span className="shrink-0 text-muted-foreground tabular-nums">
              {time.format(entry.at)}
            </span>
            <span className="min-w-0 flex-1 truncate text-foreground">
              {t("collaboration.activity.line", {
                name: entry.name,
                what: liveSummaryText(entry.summary, t),
              })}
            </span>
            <span className={cn("shrink-0", OUTCOME_TONE[entry.outcome])}>
              {t(`collaboration.activity.outcome.${entry.outcome}`)}
              {entry.by
                ? ` · ${t("collaboration.activity.by", { name: entry.by })}`
                : ""}
            </span>
            {entry.id === undoableId && (
              <Button
                variant="outline"
                size="xs"
                onClick={() => useCollabLiveStore.getState().undoLastPush()}
              >
                {t("collaboration.live.undo")}
              </Button>
            )}
          </li>
        ))}
    </ol>
  )
}
