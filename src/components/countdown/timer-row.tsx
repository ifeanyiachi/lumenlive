import { memo } from "react"
import { useTranslation } from "react-i18next"
import {
  CopyIcon,
  EllipsisIcon,
  LockIcon,
  PencilIcon,
  PlayIcon,
  TrashIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useCountdownStore } from "@/stores/countdown-store"
import type { CountdownTimer } from "@/types/alert"
import { cn } from "@/lib/utils"
import { formatShortTime } from "@/lib/i18n/format"
import { formatTimerDuration } from "@/lib/countdown/timer"
import {
  clockTimeOfDay,
  duplicateTimer,
  isBuiltInTimer,
} from "@/lib/countdown/lifecycle"

/**
 * One saved timer in the popover list: name, its length (or target time), a
 * single Start button, and a "⋯" menu holding the rarer actions — Edit,
 * Duplicate, Delete — so a destructive click never sits beside Start. The
 * built-in timer shows Delete disabled with the reason instead of hiding it.
 *
 * Memoised: `timer` is the store's object (stable until edited) and `onEdit`
 * is a stable callback from the popover.
 */
export const TimerRow = memo(function TimerRow({
  timer,
  emphasized,
  onEdit,
}: {
  timer: CountdownTimer
  /** Filled Start button when nothing is running; outlined otherwise. */
  emphasized: boolean
  onEdit: (timer: CountdownTimer) => void
}) {
  const { t } = useTranslation("countdown")
  const builtIn = isBuiltInTimer(timer.id)
  const target =
    timer.mode === "clock" ? clockTimeOfDay(timer.targetTime) : null
  const detail =
    timer.mode === "clock"
      ? t("trigger.untilTime", {
          time: target ? formatShortTime(target) : "--:--",
        })
      : formatTimerDuration(timer.durationSeconds)

  return (
    <div className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-foreground/5">
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[0.8125rem] font-semibold text-foreground">
          {timer.label}
        </span>
        <span className="text-[0.6875rem] text-muted-foreground tabular-nums">
          {detail}
        </span>
      </div>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            className="size-7 text-muted-foreground"
            aria-label={t("trigger.moreOptions", { label: timer.label })}
          >
            <EllipsisIcon className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          <DropdownMenuItem onSelect={() => onEdit(timer)}>
            <PencilIcon />
            {t("trigger.edit")}
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() =>
              useCountdownStore
                .getState()
                .createTimer(
                  duplicateTimer(
                    timer,
                    crypto.randomUUID(),
                    t("trigger.copyLabel", { label: timer.label })
                  )
                )
            }
          >
            <CopyIcon />
            {t("trigger.duplicate")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {builtIn ? (
            <DropdownMenuItem disabled className="flex-col items-start gap-0.5">
              <span className="flex items-center gap-2">
                <LockIcon />
                {t("trigger.delete")}
              </span>
              <span className="text-[0.625rem]">
                {t("trigger.builtInLocked")}
              </span>
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem
              variant="destructive"
              onSelect={() =>
                useCountdownStore.getState().deleteTimer(timer.id)
              }
            >
              <TrashIcon />
              {t("trigger.delete")}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <Button
        size="icon-sm"
        variant={emphasized ? "default" : "outline"}
        className={cn(
          "size-8 rounded-full",
          !emphasized && "border-primary/40 text-primary-text"
        )}
        aria-label={t("trigger.start", { label: timer.label })}
        onClick={() => useCountdownStore.getState().startCountdown(timer.id)}
      >
        <PlayIcon className="size-3.5 fill-current" />
      </Button>
    </div>
  )
})
