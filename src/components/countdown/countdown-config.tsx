import { useMemo, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { ChevronDownIcon, MinusIcon, PlusIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Slider } from "@/components/ui/slider"
import { ColorSwatch } from "@/components/ui/color-swatch"
import { useThemesStore } from "@/stores/themes"
import { useSettingsStore } from "@/stores"
import { buildThemeRegistry } from "@/lib/theme/registry"
import { currentDefaultThemeId } from "@/lib/theme/defaults"
import { ThemeThumbnail } from "@/components/broadcast/theme-thumbnail"
import { ThemedTimerPreview } from "@/components/countdown/themed-timer-preview"
import { countdownDisplayText } from "@/lib/countdown/display-text"
import { parseAmount } from "@/lib/countdown/amount"
import { clampTimerSeconds, shiftClockTime } from "@/lib/countdown/lifecycle"
import { formatCountdownTime, formatTimerDuration } from "@/lib/countdown/timer"
import type { Theme } from "@/types/theme"
import type {
  CountdownEndAction,
  CountdownFormat,
  CountdownTimer,
} from "@/types/alert"
import { cn } from "@/lib/utils"
import { CONTENT_COLORS } from "@/lib/content-colors"

/** Quick-pick durations (seconds) offered under the duration stepper. */
const DURATION_PRESETS = [300, 600, 900, 1200, 1800, 2700]

/** Default thresholds used when a warning is switched on from "off". */
const DEFAULT_WARN_SECONDS = 300
const DEFAULT_DANGER_SECONDS = 60

/** A sample remaining time for previews of clock timers (no fixed length). */
const CLOCK_PREVIEW_SECONDS = 15 * 60

type Position = CountdownTimer["position"]
type Section = "appearance" | "warnings" | "end"

/** The 3×3 placement grid; `null` cells are positions the output lacks. */
const POSITION_GRID: (Exclude<Position, "fullscreen"> | null)[] = [
  "top-left",
  "top-center",
  "top-right",
  null,
  "center",
  null,
  "bottom-left",
  "bottom-center",
  "bottom-right",
]

const POSITION_KEY: Record<Position, string> = {
  "top-left": "topLeft",
  "top-center": "topCenter",
  "top-right": "topRight",
  center: "center",
  "bottom-left": "bottomLeft",
  "bottom-center": "bottomCenter",
  "bottom-right": "bottomRight",
  fullscreen: "fullScreen",
}

/** Where the preview box sits inside the 16:9 frame, per position. */
const PREVIEW_PLACEMENT: Record<Position, string> = {
  "top-left": "items-start justify-start",
  "top-center": "items-start justify-center",
  "top-right": "items-start justify-end",
  center: "items-center justify-center",
  "bottom-left": "items-end justify-start",
  "bottom-center": "items-end justify-center",
  "bottom-right": "items-end justify-end",
  fullscreen: "items-center justify-center",
}

const END_ACTIONS: { value: CountdownEndAction; key: string }[] = [
  { value: "flash", key: "flash" },
  { value: "overtime", key: "overtime" },
  { value: "hide", key: "hide" },
  { value: "none", key: "stay" },
]

const FORMATS: CountdownFormat[] = ["mm:ss", "hh:mm:ss", "minutes"]

/**
 * The countdown timer editor ("Edit timer" dialog body). The essentials — name,
 * type, and the duration or target time — are always visible; everything else
 * sits in collapsible sections whose headers summarise the current setting, so
 * the dialog reads short until the operator opens what they need. Edits stay in
 * a local draft until Save.
 */
export function TimerEditor({
  timer,
  onSave,
  onCancel,
  onOpenThemeDesigner,
}: {
  timer: CountdownTimer
  onSave: (timer: CountdownTimer) => void
  onCancel: () => void
  onOpenThemeDesigner: () => void
}) {
  const { t } = useTranslation("countdown")
  const [draft, setDraft] = useState(timer)
  const [openSection, setOpenSection] = useState<Section | null>(null)
  const update = (patch: Partial<CountdownTimer>) =>
    setDraft((d) => ({ ...d, ...patch }))

  // The same countdown themes the Theme Manager lists, from the same registry
  // and in its order: the app-wide countdown default first, then the rest.
  const customThemes = useThemesStore((s) => s.customThemes)
  const scriptureDefaultThemeId = useSettingsStore(
    (s) => s.scriptureDefaultThemeId
  )
  const songSlideDefaults = useSettingsStore((s) => s.songSlideDefaults)
  const otherThemeDefaultIds = useSettingsStore((s) => s.otherThemeDefaultIds)
  const { countdownThemes, defaultThemeId } = useMemo(() => {
    const preferred = currentDefaultThemeId("countdown", {
      scriptureDefaultThemeId,
      songSlideDefaults,
      otherThemeDefaultIds,
    })
    const themes = buildThemeRegistry(customThemes)
      .filter((theme) => theme.type === "countdown")
      .sort((a, b) => (a.id === preferred ? -1 : b.id === preferred ? 1 : 0))
    return {
      countdownThemes: themes,
      defaultThemeId: themes.some((theme) => theme.id === preferred)
        ? (preferred ?? undefined)
        : themes[0]?.id,
    }
  }, [
    customThemes,
    scriptureDefaultThemeId,
    songSlideDefaults,
    otherThemeDefaultIds,
  ])
  const isThemed = draft.styleMode === "theme"
  const selectedTheme = isThemed
    ? countdownThemes.find((theme) => theme.id === draft.themeId)
    : undefined

  const sampleSeconds =
    draft.mode === "duration" ? draft.durationSeconds : CLOCK_PREVIEW_SECONDS
  const formatLabel = (format: CountdownFormat) =>
    format === "minutes"
      ? t("editor.formatMinutes", {
          minutes: formatCountdownTime(sampleSeconds, "minutes"),
        })
      : formatCountdownTime(sampleSeconds, format)

  const toggle = (section: Section) =>
    setOpenSection((open) => (open === section ? null : section))

  const appearanceSummary = isThemed
    ? selectedTheme
      ? t("editor.summaryTheme", {
          name: selectedTheme.name,
          format: formatLabel(draft.format),
        })
      : t("editor.summaryNoTheme")
    : t("editor.summaryCustom", {
        position: t(`editor.${POSITION_KEY[draft.position]}`),
        size: draft.fontSize,
        format: formatLabel(draft.format),
      })

  const warningParts = [
    draft.warnSeconds != null &&
      t("editor.summaryWarnAmber", {
        time: formatTimerDuration(draft.warnSeconds),
      }),
    draft.dangerSeconds != null &&
      t("editor.summaryWarnRed", {
        time: formatTimerDuration(draft.dangerSeconds),
      }),
  ].filter(Boolean)
  const warningsSummary =
    warningParts.length > 0
      ? warningParts.join(" · ")
      : t("editor.summaryWarnOff")

  const endKey =
    END_ACTIONS.find((a) => a.value === draft.endAction)?.key ?? "flash"

  return (
    <div className="flex flex-col">
      <TimerPreview
        draft={draft}
        sampleSeconds={sampleSeconds}
        theme={selectedTheme ?? null}
        label={t("editor.preview")}
      />

      <div className="flex flex-col gap-4 px-5 py-4">
        <div className="flex flex-col gap-1.5">
          <label
            htmlFor="countdown-name"
            className="text-xs font-semibold text-muted-foreground"
          >
            {t("editor.name")}
          </label>
          <Input
            id="countdown-name"
            value={draft.label}
            onChange={(e) => update({ label: e.target.value })}
            className="h-9"
          />
          <span className="text-[0.6875rem] text-muted-foreground">
            {t("editor.nameHint")}
          </span>
        </div>

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="countdown-display-text"
              className="text-xs font-semibold text-muted-foreground"
            >
              {t("editor.displayText")}
            </label>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              {t("editor.showLabel")}
              <Switch
                checked={draft.showLabel}
                onCheckedChange={(showLabel) => update({ showLabel })}
              />
            </label>
          </div>
          <Input
            id="countdown-display-text"
            value={draft.displayText ?? ""}
            disabled={!draft.showLabel}
            placeholder={
              isThemed
                ? t("editor.displayTextThemePlaceholder")
                : t("editor.displayTextPlaceholder")
            }
            onChange={(e) => update({ displayText: e.target.value })}
            className="h-9"
          />
        </div>

        <Segmented
          label={t("editor.modeLabel")}
          value={draft.mode}
          onChange={(mode) => update({ mode })}
          options={[
            { value: "duration", label: t("editor.durationMode") },
            { value: "clock", label: t("editor.clockMode") },
          ]}
        />

        {draft.mode === "duration" ? (
          <DurationField
            seconds={draft.durationSeconds}
            onChange={(durationSeconds) => update({ durationSeconds })}
          />
        ) : (
          <ClockField
            value={draft.targetTime ?? "10:00"}
            onChange={(targetTime) => update({ targetTime })}
          />
        )}

        <div className="overflow-hidden rounded-xl border border-border">
          <SectionHeader
            title={t("editor.appearance")}
            summary={appearanceSummary}
            open={openSection === "appearance"}
            onToggle={() => toggle("appearance")}
          />
          {openSection === "appearance" && (
            <div className="flex flex-col gap-4 border-t border-border px-3.5 py-3.5">
              <Segmented
                label={t("editor.styleLabel")}
                value={isThemed ? "theme" : "custom"}
                onChange={(mode) =>
                  update({
                    styleMode: mode,
                    // Auto-select a theme the first time Theme mode is chosen
                    // so the picker isn't empty; keep any prior choice.
                    themeId:
                      mode === "theme"
                        ? (draft.themeId ?? defaultThemeId)
                        : draft.themeId,
                  })
                }
                options={[
                  { value: "custom", label: t("editor.custom") },
                  { value: "theme", label: t("editor.theme") },
                ]}
              />

              {isThemed ? (
                <div className="flex flex-col gap-2.5">
                  {countdownThemes.length === 0 ? (
                    <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border-strong px-3 py-4 text-center">
                      <span className="text-xs text-muted-foreground">
                        {t("editor.noThemes")}
                      </span>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={onOpenThemeDesigner}
                      >
                        {t("editor.openThemeDesigner")}
                      </Button>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-2">
                      {countdownThemes.map((theme) => {
                        const selected = theme.id === draft.themeId
                        return (
                          <button
                            key={theme.id}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => update({ themeId: theme.id })}
                            className={cn(
                              "flex flex-col gap-1.5 rounded-lg border p-1.5 text-left transition-colors",
                              selected
                                ? "border-primary ring-1 ring-primary"
                                : "border-border hover:border-border-strong"
                            )}
                          >
                            <ThemeThumbnail theme={theme} />
                            <span
                              className={cn(
                                "truncate px-0.5 text-[0.6875rem] font-semibold",
                                selected
                                  ? "text-foreground"
                                  : "text-muted-foreground"
                              )}
                            >
                              {theme.name}
                            </span>
                          </button>
                        )
                      })}
                      <button
                        type="button"
                        onClick={onOpenThemeDesigner}
                        className="flex min-h-20 flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-border-strong text-[0.6875rem] font-semibold text-muted-foreground transition-colors hover:text-foreground"
                      >
                        <PlusIcon className="size-4" />
                        {t("editor.newTheme")}
                      </button>
                    </div>
                  )}
                  <p className="text-[0.6875rem] leading-relaxed text-muted-foreground">
                    {t("editor.themeHint")}
                  </p>
                </div>
              ) : (
                <>
                  <div className="flex flex-col gap-1.5">
                    <span className="text-xs font-semibold text-muted-foreground">
                      {t("editor.position")}
                    </span>
                    <div className="flex gap-2">
                      <div className="grid aspect-video flex-1 grid-cols-3 grid-rows-3 gap-1 rounded-lg border border-border bg-sunken p-1">
                        {POSITION_GRID.map((position, i) =>
                          position ? (
                            <button
                              key={position}
                              type="button"
                              aria-label={t(`editor.${POSITION_KEY[position]}`)}
                              aria-pressed={draft.position === position}
                              onClick={() => update({ position })}
                              className={cn(
                                "rounded-sm border transition-colors",
                                draft.position === position
                                  ? "border-primary bg-primary"
                                  : "border-dashed border-border-strong hover:border-primary hover:bg-primary/15"
                              )}
                            />
                          ) : (
                            <span key={`gap-${i}`} />
                          )
                        )}
                      </div>
                      <button
                        type="button"
                        aria-pressed={draft.position === "fullscreen"}
                        onClick={() => update({ position: "fullscreen" })}
                        className={cn(
                          "flex w-24 flex-col items-center justify-center gap-0.5 rounded-lg border text-[0.6875rem] font-semibold transition-colors",
                          draft.position === "fullscreen"
                            ? "border-primary bg-primary/15 text-foreground"
                            : "border-border text-muted-foreground hover:border-border-strong"
                        )}
                      >
                        {t("editor.fullScreen")}
                        <span className="text-[0.625rem] font-normal">
                          {t("editor.fullScreenHint")}
                        </span>
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <label className="flex h-10 items-center gap-2 rounded-lg border border-border px-2.5 text-xs">
                      <ColorSwatch
                        value={
                          draft.backgroundColor.startsWith("rgba")
                            ? CONTENT_COLORS.black
                            : draft.backgroundColor
                        }
                        onChange={(backgroundColor) =>
                          update({ backgroundColor })
                        }
                        className="size-6"
                      />
                      {t("editor.boxColor")}
                    </label>
                    <label className="flex h-10 items-center gap-2 rounded-lg border border-border px-2.5 text-xs">
                      <ColorSwatch
                        value={draft.textColor}
                        onChange={(textColor) => update({ textColor })}
                        className="size-6"
                      />
                      {t("editor.textColor")}
                    </label>
                  </div>

                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between text-xs">
                      <span
                        id="countdown-size"
                        className="font-semibold text-muted-foreground"
                      >
                        {t("editor.size")}
                      </span>
                      <span className="tabular-nums">
                        {t("editor.sizeValue", { size: draft.fontSize })}
                      </span>
                    </div>
                    <Slider
                      aria-labelledby="countdown-size"
                      min={16}
                      max={200}
                      step={1}
                      value={[draft.fontSize]}
                      onValueChange={([fontSize]) => update({ fontSize })}
                    />
                  </div>
                </>
              )}

              <Segmented
                label={t("editor.format")}
                value={draft.format}
                onChange={(format) => update({ format })}
                options={FORMATS.map((format) => ({
                  value: format,
                  label: formatLabel(format),
                }))}
                numeric
              />
            </div>
          )}

          <div className="border-t border-border">
            <SectionHeader
              title={t("editor.warnings")}
              summary={warningsSummary}
              open={openSection === "warnings"}
              onToggle={() => toggle("warnings")}
              adornment={
                <span className="flex gap-1" aria-hidden>
                  {draft.warnSeconds != null && (
                    <span className="size-2 rounded-full bg-warning" />
                  )}
                  {draft.dangerSeconds != null && (
                    <span className="size-2 rounded-full bg-danger" />
                  )}
                </span>
              }
            />
            {openSection === "warnings" && (
              <div className="flex flex-col gap-3 border-t border-border px-3.5 py-3.5">
                <WarningRow
                  label={t("editor.amberAt")}
                  dotClass="bg-warning"
                  seconds={draft.warnSeconds}
                  fallback={DEFAULT_WARN_SECONDS}
                  onChange={(warnSeconds) => update({ warnSeconds })}
                />
                <WarningRow
                  label={t("editor.redAt")}
                  dotClass="bg-danger"
                  seconds={draft.dangerSeconds}
                  fallback={DEFAULT_DANGER_SECONDS}
                  onChange={(dangerSeconds) => update({ dangerSeconds })}
                />
              </div>
            )}
          </div>

          <div className="border-t border-border">
            <SectionHeader
              title={t("editor.whenZero")}
              summary={t(`editor.${endKey}Hint`)}
              open={openSection === "end"}
              onToggle={() => toggle("end")}
              adornment={
                <span className="text-xs font-semibold text-foreground">
                  {t(`editor.${endKey}`)}
                </span>
              }
            />
            {openSection === "end" && (
              <div className="grid grid-cols-2 gap-1.5 border-t border-border px-3.5 py-3.5">
                {END_ACTIONS.map((action) => {
                  const selected = draft.endAction === action.value
                  return (
                    <button
                      key={action.value}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => update({ endAction: action.value })}
                      className={cn(
                        "flex flex-col gap-0.5 rounded-lg border px-2.5 py-2 text-left transition-colors",
                        selected
                          ? "border-primary bg-primary/10"
                          : "border-border hover:border-border-strong"
                      )}
                    >
                      <span className="text-xs font-semibold text-foreground">
                        {t(`editor.${action.key}`)}
                      </span>
                      <span className="text-[0.625rem] text-muted-foreground">
                        {t(`editor.${action.key}Hint`)}
                      </span>
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
        <Button variant="outline" size="sm" onClick={onCancel}>
          {t("editor.cancel")}
        </Button>
        <Button size="sm" onClick={() => onSave(draft)}>
          {t("editor.save")}
        </Button>
      </div>
    </div>
  )
}

/** A 16:9 mock of the output showing where and how the timer will appear. */
function TimerPreview({
  draft,
  sampleSeconds,
  theme,
  label,
}: {
  draft: CountdownTimer
  sampleSeconds: number
  theme: Theme | null
  label: string
}) {
  const time = formatCountdownTime(sampleSeconds, draft.format)
  const displayText = countdownDisplayText(draft)
  const name = displayText ? (
    <span className="text-[0.625rem] font-semibold tracking-widest uppercase opacity-80">
      {displayText}
    </span>
  ) : null

  // A themed timer previews the real composition, so choosing a theme swaps
  // the preview to it straight away.
  if (theme) {
    return (
      <div className="px-5">
        <div className="relative overflow-hidden rounded-lg border border-border">
          <ThemedTimerPreview
            theme={theme}
            draft={draft}
            sampleSeconds={sampleSeconds}
          />
          <PreviewTag label={label} />
        </div>
      </div>
    )
  }

  const fullscreen = draft.position === "fullscreen"
  // Scale the configured px size into the ~400px-wide preview frame.
  const fontPx = Math.max(12, Math.min(48, draft.fontSize * 0.35))
  const box = (
    <span
      className={cn(
        "flex flex-col items-center gap-0.5",
        fullscreen ? "size-full justify-center" : "rounded-md px-3 py-1.5"
      )}
      style={{ backgroundColor: draft.backgroundColor, color: draft.textColor }}
    >
      {name}
      <span
        className="leading-none font-extrabold tabular-nums"
        style={{ fontSize: fontPx }}
      >
        {time}
      </span>
    </span>
  )

  return (
    <div className="px-5">
      <div
        className={cn(
          "relative flex aspect-video overflow-hidden rounded-lg border border-border bg-elevated",
          fullscreen ? "" : "p-3",
          PREVIEW_PLACEMENT[draft.position]
        )}
      >
        {box}
        <PreviewTag label={label} />
      </div>
    </div>
  )
}

function PreviewTag({ label }: { label: string }) {
  return (
    <span className="absolute bottom-1.5 left-2 text-[0.625rem] font-semibold text-muted-foreground">
      {label}
    </span>
  )
}

/** A two-or-three-way pill toggle; `aria-pressed` buttons in a labelled group. */
function Segmented<T extends string>({
  label,
  value,
  onChange,
  options,
  numeric,
}: {
  label: string
  value: T
  onChange: (value: T) => void
  options: { value: T; label: string }[]
  numeric?: boolean
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-semibold text-muted-foreground">
        {label}
      </span>
      <div
        role="group"
        aria-label={label}
        className="grid gap-0.5 rounded-lg border border-border bg-sunken p-0.5"
        style={{
          gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))`,
        }}
      >
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={option.value === value}
            onClick={() => onChange(option.value)}
            className={cn(
              "h-8 truncate rounded-md px-2 text-xs font-semibold transition-colors",
              numeric && "tabular-nums",
              option.value === value
                ? "bg-elevated text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  )
}

function SectionHeader({
  title,
  summary,
  open,
  onToggle,
  adornment,
}: {
  title: string
  summary: string
  open: boolean
  onToggle: () => void
  adornment?: ReactNode
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className="flex w-full items-center gap-2.5 px-3.5 py-3 text-left transition-colors hover:bg-foreground/5"
    >
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[0.8125rem] font-semibold text-foreground">
          {title}
        </span>
        <span className="truncate text-[0.6875rem] text-muted-foreground tabular-nums">
          {summary}
        </span>
      </span>
      {adornment}
      <ChevronDownIcon
        className={cn(
          "size-4 shrink-0 text-muted-foreground transition-transform",
          open && "rotate-180"
        )}
      />
    </button>
  )
}

/**
 * The big duration stepper: −1m · typed value · +1m, plus presets. The text is
 * edited freely and committed on blur/Enter through {@link parseAmount}, so
 * "35", "35m" and "35:00" all work; an unparseable entry reverts.
 */
function DurationField({
  seconds,
  onChange,
}: {
  seconds: number
  onChange: (seconds: number) => void
}) {
  const { t } = useTranslation("countdown")
  const [text, setText] = useState<string | null>(null)
  const shown = text ?? formatTimerDuration(seconds)
  const invalid =
    text != null && text.trim() !== "" && parseAmount(text) == null

  const commit = () => {
    if (text == null) return
    const parsed = parseAmount(text)
    if (parsed != null) onChange(clampTimerSeconds(parsed))
    setText(null)
  }

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center gap-3">
        <Button
          variant="outline"
          size="icon-lg"
          className="size-11 rounded-xl"
          aria-label={t("editor.decreaseMinute")}
          onClick={() => {
            setText(null)
            onChange(clampTimerSeconds(seconds - 60))
          }}
        >
          <MinusIcon />
        </Button>
        <Input
          aria-label={t("editor.durationLabel")}
          aria-invalid={invalid || undefined}
          value={shown}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault()
              commit()
            }
          }}
          className="h-14 flex-1 border-transparent bg-transparent text-center text-4xl font-extrabold tracking-tight tabular-nums shadow-none md:text-4xl dark:bg-transparent"
        />
        <Button
          variant="outline"
          size="icon-lg"
          className="size-11 rounded-xl"
          aria-label={t("editor.increaseMinute")}
          onClick={() => {
            setText(null)
            onChange(clampTimerSeconds(seconds + 60))
          }}
        >
          <PlusIcon />
        </Button>
      </div>
      {invalid && (
        <span className="text-center text-[0.6875rem] text-danger-text">
          {t("editor.durationInvalid")}
        </span>
      )}
      <div className="grid grid-cols-6 gap-1.5">
        {DURATION_PRESETS.map((secs) => (
          <button
            key={secs}
            type="button"
            aria-pressed={seconds === secs}
            onClick={() => {
              setText(null)
              onChange(secs)
            }}
            className={cn(
              "h-7 rounded-full border text-[0.6875rem] font-semibold tabular-nums transition-colors",
              seconds === secs
                ? "border-primary bg-primary/15 text-primary-text"
                : "border-border text-muted-foreground hover:border-border-strong"
            )}
          >
            {t("editor.durationPreset", { minutes: secs / 60 })}
          </button>
        ))}
      </div>
    </div>
  )
}

/** Target time-of-day with ±5 minute nudges and the today/tomorrow rule. */
function ClockField({
  value,
  onChange,
}: {
  value: string
  onChange: (value: string) => void
}) {
  const { t } = useTranslation("countdown")
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-3">
        <Button
          variant="outline"
          className="h-11 w-14 rounded-xl text-xs font-bold tabular-nums"
          aria-label={t("editor.earlierFive")}
          onClick={() => onChange(shiftClockTime(value, -5))}
        >
          {t("editor.minusFive")}
        </Button>
        <Input
          type="time"
          aria-label={t("editor.targetTime")}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="h-14 flex-1 text-center text-3xl font-extrabold tabular-nums md:text-3xl"
        />
        <Button
          variant="outline"
          className="h-11 w-14 rounded-xl text-xs font-bold tabular-nums"
          aria-label={t("editor.laterFive")}
          onClick={() => onChange(shiftClockTime(value, 5))}
        >
          {t("editor.plusFive")}
        </Button>
      </div>
      <p className="text-center text-[0.6875rem] text-muted-foreground">
        {t("editor.targetTimeHint")}
      </p>
    </div>
  )
}

/**
 * One urgency threshold: a switch (on/off) and the time it triggers at. Off
 * stores `undefined`; switching on restores the last value or `fallback`.
 */
function WarningRow({
  label,
  dotClass,
  seconds,
  fallback,
  onChange,
}: {
  label: string
  dotClass: string
  seconds: number | undefined
  fallback: number
  onChange: (seconds: number | undefined) => void
}) {
  const { t } = useTranslation("countdown")
  const [text, setText] = useState<string | null>(null)
  const [lastOn, setLastOn] = useState(seconds ?? fallback)
  const enabled = seconds != null
  const shown = text ?? (enabled ? formatTimerDuration(seconds) : "")
  const invalid =
    text != null && text.trim() !== "" && parseAmount(text) == null

  const commit = () => {
    if (text == null) return
    const parsed = parseAmount(text)
    if (parsed != null) {
      onChange(parsed)
      setLastOn(parsed)
    }
    setText(null)
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2.5 text-xs">
        <span className={cn("size-2 shrink-0 rounded-full", dotClass)} />
        <span className="flex-1 text-muted-foreground">{label}</span>
        <Input
          aria-label={label}
          aria-invalid={invalid || undefined}
          disabled={!enabled}
          placeholder={t("editor.summaryWarnOff")}
          value={shown}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault()
              commit()
            }
          }}
          className="h-8 w-20 text-center text-xs font-bold tabular-nums"
        />
        <Switch
          aria-label={`${t("editor.warningToggle")}: ${label}`}
          checked={enabled}
          onCheckedChange={(on) => {
            setText(null)
            if (on) onChange(lastOn)
            else {
              if (seconds != null) setLastOn(seconds)
              onChange(undefined)
            }
          }}
        />
      </div>
      {invalid && (
        <span className="pl-4.5 text-[0.6875rem] text-danger-text">
          {t("editor.warningInvalid")}
        </span>
      )}
    </div>
  )
}
