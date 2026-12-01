import { useCallback, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { PlusIcon, TimerIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useCountdownStore } from "@/stores/countdown-store"
import { requireFeature } from "@/components/entitlements/require-feature"
import type { CountdownTimer } from "@/types/alert"
import { DEFAULT_COUNTDOWN } from "@/types/alert"
import { createTimerDraft } from "@/lib/countdown/lifecycle"
import { TimerEditor } from "@/components/countdown/countdown-config"
import { ActiveCountdownCard } from "@/components/countdown/active-countdown-card"
import { TimerRow } from "@/components/countdown/timer-row"

/** Quick-start lengths (minutes) offered when nothing is running. */
const QUICK_START_MINUTES = [1, 3, 5, 10]

/**
 * The transport-bar countdown control. The popover leads with whatever is
 * running (one {@link ActiveCountdownCard} per run), then the saved timers that
 * aren't, then "New timer". With nothing running it offers quick-start lengths
 * that borrow the built-in timer's look.
 */
export function CountdownTrigger() {
  const { t } = useTranslation("countdown")
  const { t: tControls } = useTranslation("controls")
  const timers = useCountdownStore((s) => s.timers)
  const activeCountdowns = useCountdownStore((s) => s.activeCountdowns)
  // Countdown timers are a Starter capability. Gate at the popover: a Free
  // operator gets the upgrade prompt instead of the panel, so no inner action
  // (start / create / adjust) can reach the audience.
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [editorOpen, setEditorOpen] = useState(false)
  const [editingTimer, setEditingTimer] = useState<CountdownTimer | null>(null)
  // Lifted so the last custom amount is offered again on every card.
  const [customAmount, setCustomAmount] = useState("2:00")

  const hasActive = activeCountdowns.length > 0
  const idleTimers = useMemo(() => {
    const running = new Set(activeCountdowns.map((c) => c.timerId))
    return timers.filter((timer) => !running.has(timer.id))
  }, [timers, activeCountdowns])
  const quickStartTimer = timers.find((tm) => tm.id === DEFAULT_COUNTDOWN.id)

  const openEditor = useCallback((timer: CountdownTimer) => {
    setEditingTimer(timer)
    setEditorOpen(true)
  }, [])

  const openThemeDesigner = useCallback(() => {
    setEditorOpen(false)
    setPopoverOpen(false)
    const open = () => useBroadcastStore.getState().setDesignerOpen(true)
    if (
      requireFeature("theme_designer", tControls("themeDesignerFeature"), open)
    )
      open()
  }, [tControls])

  const isExisting =
    editingTimer != null && timers.some((tm) => tm.id === editingTimer.id)

  return (
    <>
      <Popover
        open={popoverOpen}
        onOpenChange={(open) => {
          if (
            open &&
            !requireFeature("countdown", t("trigger.featureName"), () =>
              setPopoverOpen(true)
            )
          )
            return
          setPopoverOpen(open)
        }}
      >
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            title={t("trigger.title")}
            aria-label={t("trigger.title")}
            data-tour="countdown"
            className="relative"
          >
            <TimerIcon className="size-3.5" />
            {hasActive && (
              <span className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-success" />
            )}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-80 p-0">
          <div className="flex items-center justify-between border-b border-border px-3.5 py-2.5">
            <span className="text-sm font-bold text-foreground">
              {t("trigger.title")}
            </span>
            {hasActive ? (
              <Button
                variant="ghost"
                size="xs"
                className="text-danger-text"
                onClick={() => useCountdownStore.getState().dismissAll()}
              >
                {t("trigger.stopAll")}
              </Button>
            ) : (
              <span className="text-[0.6875rem] text-muted-foreground">
                {t("trigger.nothingRunning")}
              </span>
            )}
          </div>

          <div className="flex max-h-[70vh] flex-col overflow-y-auto">
            {hasActive && (
              <div className="flex flex-col gap-2.5 p-3">
                {activeCountdowns.map((c) => (
                  <ActiveCountdownCard
                    key={c.id}
                    countdownId={c.id}
                    customAmount={customAmount}
                    onCustomAmountChange={setCustomAmount}
                  />
                ))}
              </div>
            )}

            {!hasActive && quickStartTimer && (
              <div className="flex flex-col gap-2 px-3.5 pt-3 pb-1">
                <span className="text-[0.6875rem] font-semibold text-muted-foreground">
                  {t("trigger.quickStart")}
                </span>
                <div className="grid grid-cols-4 gap-1.5">
                  {QUICK_START_MINUTES.map((minutes) => (
                    <Button
                      key={minutes}
                      variant="outline"
                      size="sm"
                      className="font-semibold tabular-nums"
                      aria-label={t("trigger.quickStartAria", { minutes })}
                      onClick={() =>
                        useCountdownStore
                          .getState()
                          .startCountdown(quickStartTimer.id, minutes * 60)
                      }
                    >
                      {t("trigger.quickStartMinutes", { minutes })}
                    </Button>
                  ))}
                </div>
              </div>
            )}

            {idleTimers.length > 0 && (
              <div className="flex flex-col px-1.5 pt-2 pb-1.5">
                <span className="px-2 pb-1 text-[0.6875rem] font-semibold text-muted-foreground">
                  {hasActive
                    ? t("trigger.otherTimers")
                    : t("trigger.savedTimers")}
                </span>
                {idleTimers.map((timer) => (
                  <TimerRow
                    key={timer.id}
                    timer={timer}
                    emphasized={!hasActive}
                    onEdit={openEditor}
                  />
                ))}
              </div>
            )}
          </div>

          <div className="border-t border-border p-1.5">
            <Button
              variant="ghost"
              size="sm"
              className="w-full text-xs text-muted-foreground"
              onClick={() =>
                openEditor(
                  createTimerDraft(crypto.randomUUID(), t("trigger.newTimer"))
                )
              }
            >
              <PlusIcon className="size-3.5" />
              {t("trigger.newTimer")}
            </Button>
          </div>
        </PopoverContent>
      </Popover>

      <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
        <DialogContent className="max-h-[90vh] max-w-md gap-0 overflow-y-auto p-0">
          <DialogHeader className="px-5 pt-4 pb-3">
            <DialogTitle className="text-base">
              {isExisting ? t("trigger.editTimer") : t("trigger.newTimer")}
            </DialogTitle>
            <DialogDescription className="sr-only">
              {editingTimer?.label}
            </DialogDescription>
          </DialogHeader>
          {editingTimer && (
            <TimerEditor
              key={editingTimer.id}
              timer={editingTimer}
              onOpenThemeDesigner={openThemeDesigner}
              onSave={(updated) => {
                const store = useCountdownStore.getState()
                if (store.timers.some((tm) => tm.id === updated.id)) {
                  store.updateTimer(updated.id, updated)
                } else {
                  store.createTimer(updated)
                }
                setEditorOpen(false)
              }}
              onCancel={() => setEditorOpen(false)}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}
