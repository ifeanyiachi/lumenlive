import { memo, useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { PauseIcon, PlayIcon, RotateCcwIcon, SquareIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useCountdownStore } from "@/stores/countdown-store"
import { cn } from "@/lib/utils"
import { formatShortTime } from "@/lib/i18n/format"
import { parseAmount } from "@/lib/countdown/amount"
import {
  clockTimeOfDay,
  computeEndEpoch,
  initialRunSeconds,
} from "@/lib/countdown/lifecycle"
import {
  computeProgressRemaining,
  computeRemainingSeconds,
  DANGER_COLOR,
  formatCountdownTime,
  formatTimerDuration,
  WARN_COLOR,
} from "@/lib/countdown/timer"

/** How often the card re-derives its readout. Half a second keeps the seconds
 *  digit honest without re-rendering the popover any faster than it needs. */
const TICK_MS = 500

type Status = "running" | "paused" | "overtime" | "finished"

/** Card chrome per state — paused is blue so it never reads as the amber warning. */
const STATUS_STYLES: Record<
  Status,
  { card: string; bar: string; pill: string }
> = {
  running: {
    card: "border-primary/30 bg-primary/8",
    bar: "bg-primary",
    pill: "bg-primary/15 text-primary-text",
  },
  paused: {
    card: "border-info/40 bg-info/8",
    bar: "bg-info",
    pill: "bg-info text-info-foreground",
  },
  overtime: {
    card: "border-danger/40 bg-danger/8",
    bar: "bg-danger",
    pill: "bg-danger text-danger-foreground",
  },
  finished: {
    card: "border-danger/40 bg-danger/8",
    bar: "bg-danger",
    pill: "bg-danger/15 text-danger-text",
  },
}

/**
 * The "hero" card for one running countdown in the popover: big live readout,
 * progress, the primary transport (−1m · Pause/Resume · +1m), quick +30s/+5m,
 * Stop, and the "± Custom" tray for adding or removing any typed amount.
 *
 * A leaf on purpose — it owns the per-tick `now`, so only this card re-renders
 * every {@link TICK_MS}, not the popover around it. The custom amount text is
 * lifted to the popover (`customAmount`) so the last amount used is offered
 * again on every card and the next time the tray opens.
 */
export const ActiveCountdownCard = memo(function ActiveCountdownCard({
  countdownId,
  customAmount,
  onCustomAmountChange,
}: {
  countdownId: string
  customAmount: string
  onCustomAmountChange: (value: string) => void
}) {
  const { t } = useTranslation("countdown")
  const countdown = useCountdownStore((s) =>
    s.activeCountdowns.find((c) => c.id === countdownId)
  )
  const timerId = countdown?.timerId
  const timer = useCountdownStore((s) =>
    s.timers.find((tm) => tm.id === timerId)
  )
  const [now, setNow] = useState(() => Date.now())
  const [trayOpen, setTrayOpen] = useState(false)

  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), TICK_MS)
    return () => clearInterval(interval)
  }, [])

  if (!countdown || !timer) return null

  const store = useCountdownStore.getState
  const isClock = countdown.mode === "clock"
  const remaining = computeRemainingSeconds(countdown, now)
  const expired = remaining <= 0
  const paused = !isClock && countdown.state === "paused"
  const status: Status = paused
    ? "paused"
    : expired && timer.endAction === "overtime"
      ? "overtime"
      : expired
        ? "finished"
        : "running"
  const styles = STATUS_STYLES[status]

  const timeText = formatCountdownTime(
    remaining,
    timer.format,
    timer.endAction === "overtime"
  )
  const urgencyColor =
    timer.dangerSeconds != null && remaining <= timer.dangerSeconds
      ? DANGER_COLOR
      : timer.warnSeconds != null && remaining <= timer.warnSeconds
        ? WARN_COLOR
        : undefined
  const progress = computeProgressRemaining(countdown, now)
  const endEpoch = computeEndEpoch(countdown, now)

  const amountSeconds = parseAmount(customAmount)
  const amountInvalid = customAmount.trim() !== "" && amountSeconds == null
  const adjust = (delta: number) => store().adjustCountdown(countdown.id, delta)

  const restartLabel = isClock
    ? (() => {
        const target = clockTimeOfDay(timer.targetTime)
        return target
          ? t("card.resetTarget", { time: formatShortTime(target) })
          : null
      })()
    : t("card.restartFrom", {
        time: formatTimerDuration(initialRunSeconds(countdown, timer)),
      })

  let preview: string | null = null
  if (amountSeconds != null) {
    if (isClock && endEpoch != null) {
      preview = t("card.addPreview", {
        time: formatShortTime(endEpoch + amountSeconds * 1000),
      })
    } else if (!isClock) {
      const time = formatCountdownTime(remaining + amountSeconds, timer.format)
      preview =
        endEpoch != null
          ? t("card.addPreviewEnds", {
              time,
              end: formatShortTime(endEpoch + amountSeconds * 1000),
            })
          : t("card.addPreview", { time })
    }
  }

  return (
    <div
      className={cn("flex flex-col gap-3 rounded-xl border p-3.5", styles.card)}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-semibold text-foreground">
          {timer.label}
        </span>
        <span
          className={cn(
            "shrink-0 rounded-full px-2 py-0.5 text-[0.625rem] font-bold tracking-wider uppercase",
            styles.pill
          )}
        >
          {t(`card.${status}`)}
        </span>
      </div>

      <div className="flex items-end justify-between gap-3">
        <span
          role="timer"
          className="text-5xl leading-none font-extrabold tracking-tight text-foreground tabular-nums"
          style={urgencyColor ? { color: urgencyColor } : undefined}
        >
          {timeText}
        </span>
        <span className="text-right text-[0.6875rem] leading-snug text-muted-foreground tabular-nums">
          {isClock ? (
            <>
              {t("card.until")}
              <br />
              <span className="text-sm font-bold text-foreground">
                {endEpoch != null ? formatShortTime(endEpoch) : "--:--"}
              </span>
            </>
          ) : (
            <>
              {t("card.ofTotal", {
                total: formatTimerDuration(countdown.durationSeconds),
              })}
              {endEpoch != null && !expired && (
                <>
                  <br />
                  {t("card.endsAt", { time: formatShortTime(endEpoch) })}
                </>
              )}
            </>
          )}
        </span>
      </div>

      <div className="h-1.5 overflow-hidden rounded-full bg-foreground/10">
        <div
          className={cn("h-full rounded-full transition-[width]", styles.bar)}
          style={{ width: `${progress * 100}%` }}
        />
      </div>

      {isClock ? (
        <div className="grid grid-cols-2 gap-2">
          <Button
            variant="outline"
            className="h-10 font-bold tabular-nums"
            aria-label={t("card.earlierMinute")}
            onClick={() => adjust(-60)}
          >
            {t("card.minusOneMinute")}
          </Button>
          <Button
            variant="outline"
            className="h-10 font-bold tabular-nums"
            aria-label={t("card.laterMinute")}
            onClick={() => adjust(60)}
          >
            {t("card.plusOneMinute")}
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-[4.5rem_minmax(0,1fr)_4.5rem] gap-2">
          <Button
            variant="outline"
            className="h-10 font-bold tabular-nums"
            aria-label={t("card.subtractMinute")}
            onClick={() => adjust(-60)}
          >
            {t("card.minusOneMinute")}
          </Button>
          {paused ? (
            <Button
              className="h-10 font-bold"
              onClick={() => store().resumeCountdown(countdown.id)}
            >
              <PlayIcon className="size-3.5 fill-current" />
              {t("card.resume")}
            </Button>
          ) : (
            <Button
              className="h-10 bg-foreground font-bold text-background hover:bg-foreground/85"
              onClick={() => store().pauseCountdown(countdown.id)}
            >
              <PauseIcon className="size-3.5 fill-current" />
              {t("card.pause")}
            </Button>
          )}
          <Button
            variant="outline"
            className="h-10 font-bold tabular-nums"
            aria-label={t("card.addMinute")}
            onClick={() => adjust(60)}
          >
            {t("card.plusOneMinute")}
          </Button>
        </div>
      )}

      <div className="flex items-center gap-1.5">
        <Button
          variant="outline"
          size="xs"
          className="rounded-full tabular-nums"
          aria-label={t("card.add30sAria")}
          onClick={() => adjust(30)}
        >
          {t("card.plus30s")}
        </Button>
        <Button
          variant="outline"
          size="xs"
          className="rounded-full tabular-nums"
          aria-label={t("card.add5mAria")}
          onClick={() => adjust(300)}
        >
          {t("card.plus5m")}
        </Button>
        <Button
          variant="outline"
          size="xs"
          aria-expanded={trayOpen}
          className={cn(
            "rounded-full",
            trayOpen && "border-primary bg-primary/15 text-primary-text"
          )}
          onClick={() => setTrayOpen((open) => !open)}
        >
          {t("card.custom")}
        </Button>
        <span className="flex-1" />
        <Button
          variant="destructive"
          size="xs"
          className="rounded-full font-semibold"
          onClick={() => store().dismissCountdown(countdown.id)}
        >
          <SquareIcon className="size-2.5 fill-current" />
          {t("card.stop")}
        </Button>
      </div>

      {trayOpen && (
        <div className="flex flex-col gap-2 rounded-lg border border-border-strong bg-background p-2.5">
          <label
            htmlFor={`countdown-amount-${countdown.id}`}
            className="text-[0.6875rem] font-semibold text-muted-foreground"
          >
            {t("card.changeBy")}
          </label>
          <div className="flex gap-1.5">
            <Button
              variant="outline"
              size="sm"
              className="flex-1 font-semibold"
              disabled={amountSeconds == null}
              onClick={() => amountSeconds != null && adjust(-amountSeconds)}
            >
              {isClock ? t("card.earlier") : t("card.remove")}
            </Button>
            <Input
              id={`countdown-amount-${countdown.id}`}
              autoFocus
              value={customAmount}
              aria-invalid={amountInvalid || undefined}
              onChange={(e) => onCustomAmountChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && amountSeconds != null) {
                  e.preventDefault()
                  adjust(amountSeconds)
                }
              }}
              className="h-8 w-20 text-center text-sm font-bold tabular-nums"
            />
            <Button
              size="sm"
              className="flex-1 font-semibold"
              disabled={amountSeconds == null}
              onClick={() => amountSeconds != null && adjust(amountSeconds)}
            >
              {isClock ? t("card.later") : t("card.add")}
            </Button>
          </div>
          <span
            className={cn(
              "text-[0.6875rem] tabular-nums",
              amountInvalid ? "text-danger-text" : "text-muted-foreground"
            )}
          >
            {amountInvalid
              ? t("card.amountInvalid")
              : (preview ?? t("card.amountHint"))}
          </span>
          {isClock && (
            <span className="text-[0.6875rem] text-muted-foreground">
              {t("card.clockNoPause")}
            </span>
          )}
          <div className="flex items-center justify-between border-t border-border pt-2">
            {restartLabel ? (
              <Button
                variant="ghost"
                size="xs"
                className="-ml-1.5 text-muted-foreground"
                onClick={() => store().restartCountdown(countdown.id)}
              >
                <RotateCcwIcon />
                {restartLabel}
              </Button>
            ) : (
              <span />
            )}
            <Button
              variant="ghost"
              size="xs"
              className="text-muted-foreground"
              onClick={() => setTrayOpen(false)}
            >
              {t("card.done")}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
})
