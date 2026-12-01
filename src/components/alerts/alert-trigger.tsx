import { memo, useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { BellIcon, PlusIcon, SendIcon, XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { useAlertStore } from "@/stores/alert-store"
import { useBroadcastStore } from "@/stores"
import { AlertPreview } from "@/components/alerts/alert-preview"
import { AlertTemplateEditor } from "@/components/alerts/alert-template-editor"
import { StageMonitorControls } from "@/components/broadcast/stage-monitor-controls"
import { StageMonitorGroupsDialog } from "@/components/broadcast/stage-monitor-groups-dialog"
import { requireFeature } from "@/components/entitlements/require-feature"
import type { ActiveAlert, AlertTemplate } from "@/types/alert"
import {
  alertCountdown,
  alertLayoutOf,
  formatTimeLeft,
  type AlertLayout,
} from "@/lib/alerts/template-editing"
import { CONTENT_COLORS } from "@/lib/content-colors"
import { cn } from "@/lib/utils"

type Tab = "audience" | "stage"

const LAYOUT_LABEL_KEYS: Record<AlertLayout, string> = {
  "top-banner": "editor.layouts.topBanner",
  "bottom-banner": "editor.layouts.bottomBanner",
  "lower-third": "editor.layouts.lowerThird",
  fullscreen: "editor.layouts.fullscreen",
}

/**
 * The bell in the transport bar. Its popover is "compose first": type the
 * message, pick a template, check the preview, send. Alerts already on air sit
 * at the top with a countdown and a take-down button. Private stage-monitor
 * cues live on a second tab, shown only when a stage output exists.
 */
export function AlertTrigger() {
  const { t } = useTranslation("alerts")
  const templates = useAlertStore((s) => s.templates)
  const activeAlerts = useAlertStore((s) => s.activeAlerts)
  const outputs = useBroadcastStore((s) => s.outputs)
  const hasStage = useMemo(
    () => outputs.some((o) => o.mode === "stage"),
    [outputs]
  )
  // A live stage cue (on any monitor) also warrants the badge now that the
  // stage-monitor inputs live inside this popover.
  const hasStageCue = useBroadcastStore(
    (s) =>
      Object.values(s.stageMessages).some((v) => v != null) ||
      Object.values(s.stageAnnouncements).some((v) => v != null)
  )

  const [popoverOpen, setPopoverOpen] = useState(false)
  const [tab, setTab] = useState<Tab>("audience")
  const [message, setMessage] = useState("")
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [groupsOpen, setGroupsOpen] = useState(false)

  const hasActive = activeAlerts.length > 0
  const activeTab: Tab = hasStage ? tab : "audience"
  // Fall back to the first template when nothing is picked yet or the picked
  // one was deleted.
  const selected =
    templates.find((x) => x.id === selectedId) ?? templates[0] ?? null
  const templateById = useMemo(
    () => new Map(templates.map((x) => [x.id, x])),
    [templates]
  )

  const send = () => {
    if (!selected) return
    useAlertStore.getState().showAlert(selected.id, message.trim())
    setMessage("")
  }

  const createTemplate = () => {
    const template: AlertTemplate = {
      id: crypto.randomUUID(),
      name: t("editor.newAlert"),
      style: "banner",
      position: "top",
      backgroundColor: CONTENT_COLORS.alertBlue,
      textColor: CONTENT_COLORS.white,
      fontSize: 32,
      duration: 10000,
      animation: "fade",
    }
    useAlertStore.getState().createTemplate(template)
    setSelectedId(template.id)
    openEditor(template.id)
  }

  const openEditor = (id: string) => {
    setPopoverOpen(false)
    setEditingId(id)
  }

  return (
    <>
      <Popover
        open={popoverOpen}
        onOpenChange={(open) => {
          // On-screen alerts are a Starter capability; gate the whole panel so a
          // Free operator can't send an alert (the stage-monitor controls inside
          // are separately Pro-gated by whether stage output exists).
          if (
            open &&
            !requireFeature("alerts", "On-screen alerts", () =>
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
            data-tour="alerts"
            className="relative"
          >
            <BellIcon className="size-3.5" />
            {(hasActive || hasStageCue) && (
              <span
                className={cn(
                  "absolute -top-0.5 -right-0.5 size-2 rounded-full",
                  // Red = audience alert on air; amber = private stage cue only.
                  hasActive ? "bg-danger" : "bg-warning"
                )}
              />
            )}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-80 gap-0 p-0">
          <div className="flex items-center justify-between border-b border-border px-3.5 py-2.5">
            <span className="text-xs font-semibold text-foreground">
              {t("trigger.heading")}
            </span>
            {hasStage && (
              <div
                role="tablist"
                className="flex rounded-md bg-sunken p-0.5"
                aria-label={t("trigger.heading")}
              >
                {(["audience", "stage"] as const).map((key) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={activeTab === key}
                    className={cn(
                      "relative h-6 rounded-[5px] px-2.5 text-[0.6875rem] font-semibold transition-colors",
                      activeTab === key
                        ? "bg-accent text-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                    onClick={() => setTab(key)}
                  >
                    {t(`trigger.${key}`)}
                    {key === "stage" && hasStageCue && (
                      <span className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-warning" />
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          {activeTab === "stage" ? (
            <StageMonitorControls onManageGroups={() => setGroupsOpen(true)} />
          ) : (
            <>
              <div className="flex max-h-[70vh] flex-col gap-3 overflow-y-auto p-3.5">
                {hasActive && (
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between">
                      <span className="flex items-center gap-1.5 text-[0.625rem] font-bold tracking-wider text-danger-text uppercase">
                        <span className="size-1.5 rounded-full bg-danger" />
                        {t("trigger.onAir")}
                      </span>
                      <Button
                        variant="ghost"
                        size="xs"
                        className="text-danger-text hover:text-danger-text"
                        onClick={() => useAlertStore.getState().dismissAll()}
                      >
                        {t("trigger.takeAllDown")}
                      </Button>
                    </div>
                    {activeAlerts.map((alert) => (
                      <OnAirAlert
                        key={alert.id}
                        alert={alert}
                        template={templateById.get(alert.templateId)}
                      />
                    ))}
                    <div className="mt-1 h-px bg-border" />
                  </div>
                )}

                <label className="flex flex-col gap-1.5">
                  <SectionLabel>
                    {hasActive
                      ? t("trigger.sendAnother")
                      : t("trigger.message")}
                  </SectionLabel>
                  <Textarea
                    rows={2}
                    className="min-h-0 resize-none text-xs md:text-xs"
                    placeholder={t("trigger.messagePlaceholder")}
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    onKeyDown={(e) => {
                      // Alerts are one line on screen, so Enter sends.
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault()
                        send()
                      }
                    }}
                  />
                </label>

                <div className="flex flex-col gap-1.5">
                  <SectionLabel>{t("trigger.template")}</SectionLabel>
                  <div className="flex flex-wrap gap-1.5">
                    {templates.map((template) => (
                      <button
                        key={template.id}
                        type="button"
                        aria-pressed={selected?.id === template.id}
                        className={cn(
                          "flex h-7 max-w-full items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors",
                          selected?.id === template.id
                            ? "border-primary bg-primary/10 text-foreground"
                            : "border-border text-foreground hover:border-foreground/30"
                        )}
                        onClick={() => setSelectedId(template.id)}
                        onDoubleClick={() => openEditor(template.id)}
                      >
                        <span
                          className="size-2 shrink-0 rounded-full"
                          style={{ backgroundColor: template.backgroundColor }}
                        />
                        <span className="truncate">{template.name}</span>
                      </button>
                    ))}
                    <button
                      type="button"
                      className="flex h-7 items-center gap-1 rounded-full border border-dashed border-border px-2.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
                      onClick={createTemplate}
                    >
                      <PlusIcon className="size-3" />
                      {t("trigger.newTemplate")}
                    </button>
                  </div>
                </div>

                {selected ? (
                  <>
                    <AlertPreview
                      template={selected}
                      message={message.trim()}
                    />
                    <div className="flex items-center justify-between gap-2 text-[0.6875rem] text-muted-foreground">
                      <span className="truncate">
                        {t(LAYOUT_LABEL_KEYS[alertLayoutOf(selected)])} ·{" "}
                        {selected.duration > 0
                          ? t("editor.seconds", {
                              count: selected.duration / 1000,
                            })
                          : t("editor.untilRemoved")}
                      </span>
                      <button
                        type="button"
                        className="shrink-0 text-primary-text hover:text-primary-text-strong hover:underline"
                        onClick={() => openEditor(selected.id)}
                      >
                        {t("trigger.editTemplate")}
                      </button>
                    </div>
                  </>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {t("trigger.noTemplates")}
                  </p>
                )}
              </div>

              <div className="border-t border-border p-3">
                <Button
                  size="sm"
                  className="w-full"
                  disabled={!selected}
                  onClick={send}
                >
                  <SendIcon className="size-3.5" />
                  {t("trigger.send")}
                </Button>
              </div>
            </>
          )}
        </PopoverContent>
      </Popover>

      <AlertTemplateEditor
        templateId={editingId}
        onOpenChange={(open) => {
          if (!open) setEditingId(null)
        }}
      />
      {/* Rendered outside the popover so it survives the popover closing. */}
      <StageMonitorGroupsDialog
        open={groupsOpen}
        onOpenChange={setGroupsOpen}
      />
    </>
  )
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <span className="text-[0.625rem] font-semibold tracking-wider text-muted-foreground uppercase">
      {children}
    </span>
  )
}

/**
 * One alert on air. A leaf with its own clock so only this row re-renders as
 * the countdown ticks, and only while the popover is open.
 */
const OnAirAlert = memo(function OnAirAlert({
  alert,
  template,
}: {
  alert: ActiveAlert
  template: AlertTemplate | undefined
}) {
  const { t } = useTranslation("alerts")
  const [now, setNow] = useState(() => Date.now())
  const timed = alert.duration > 0

  useEffect(() => {
    if (!timed) return
    const id = setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(id)
  }, [timed])

  const countdown = alertCountdown(alert, now)

  return (
    <div className="flex flex-col gap-2.5 rounded-lg border border-danger/35 bg-danger/5 p-3">
      <div className="flex items-start gap-2.5">
        <span
          className="mt-1 size-2 shrink-0 rounded-full"
          style={{
            backgroundColor:
              template?.backgroundColor ?? CONTENT_COLORS.alertRed,
          }}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-xs font-semibold text-foreground">
            {template?.name ?? t("overlay.fallbackName")}
          </span>
          <span className="line-clamp-2 text-xs text-muted-foreground">
            {alert.message}
          </span>
        </div>
      </div>
      {countdown && (
        <div className="h-1 overflow-hidden rounded-full bg-foreground/10">
          <div
            className="h-full bg-danger transition-[width] duration-200 ease-linear"
            style={{ width: `${countdown.fraction * 100}%` }}
          />
        </div>
      )}
      <div className="flex items-center justify-between">
        <span className="font-mono text-[0.6875rem] text-muted-foreground">
          {countdown
            ? t("trigger.timeLeft", {
                time: formatTimeLeft(countdown.remainingMs),
              })
            : t("editor.untilRemoved")}
        </span>
        <Button
          variant="outline"
          size="xs"
          onClick={() => useAlertStore.getState().dismissAlert(alert.id)}
        >
          <XIcon className="size-3" />
          {t("trigger.takeDown")}
        </Button>
      </div>
    </div>
  )
})
