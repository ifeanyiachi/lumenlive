import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { ChevronDownIcon, TrashIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Slider } from "@/components/ui/slider"
import { ColorSwatch } from "@/components/ui/color-swatch"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog"
import { AlertPreview } from "@/components/alerts/alert-preview"
import { ThemedAlertPreview } from "@/components/alerts/themed-alert-preview"
import { ThemeThumbnail } from "@/components/broadcast/theme-thumbnail"
import { useAlertStore } from "@/stores/alert-store"
import { useThemesStore } from "@/stores/themes"
import { useSettingsStore } from "@/stores/settings-store"
import { buildThemeRegistry, themesForPicker } from "@/lib/theme/registry"
import { resolveAlertTheme } from "@/lib/theme/resolve"
import { resolveLegacyThemeId } from "@/lib/theme/migrate"
import type { AlertTemplate } from "@/types/alert"
import {
  ALERT_LAYOUTS,
  alertDurationOptions,
  alertLayoutOf,
  alertLayoutPatch,
  readableTextColor,
  type AlertLayout,
} from "@/lib/alerts/template-editing"
import { ALERT_COLOR_PRESETS, CONTENT_COLORS } from "@/lib/content-colors"
import { cn } from "@/lib/utils"

/** Accessible names for `ALERT_COLOR_PRESETS`, in the same order. */
const PRESET_NAME_KEYS = [
  "editor.colours.red",
  "editor.colours.orange",
  "editor.colours.blue",
  "editor.colours.purple",
  "editor.colours.green",
  "editor.colours.black",
] as const

const LAYOUT_LABEL_KEYS: Record<AlertLayout, string> = {
  "top-banner": "editor.layouts.topBanner",
  "bottom-banner": "editor.layouts.bottomBanner",
  "lower-third": "editor.layouts.lowerThird",
  fullscreen: "editor.layouts.fullscreen",
}

/**
 * Edit one alert template. The four decisions that matter during a service —
 * layout, colour, how long it stays up, and its name — are always visible over
 * a faithful preview; text size and a manual text colour sit behind a "Text"
 * disclosure. A template can instead use an overlay theme (the same
 * Custom/Theme choice countdown timers offer), which replaces layout, colour
 * and text with the theme's design. Edits apply live (the store persists them,
 * debounced), so there is no save step: "Done" just closes.
 */
export function AlertTemplateEditor({
  templateId,
  onOpenChange,
}: {
  templateId: string | null
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useTranslation("alerts")
  const template = useAlertStore((s) =>
    templateId ? s.templates.find((x) => x.id === templateId) : undefined
  )

  return (
    <Dialog open={!!template} onOpenChange={onOpenChange}>
      <DialogContent className="gap-0 p-0 sm:max-w-xl" showCloseButton>
        <DialogTitle className="sr-only">{t("editor.title")}</DialogTitle>
        <DialogDescription className="sr-only">
          {t("editor.description")}
        </DialogDescription>
        {template && (
          <TemplateForm
            template={template}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function TemplateForm({
  template,
  onClose,
}: {
  template: AlertTemplate
  onClose: () => void
}) {
  const { t } = useTranslation("alerts")
  const [textOpen, setTextOpen] = useState(false)
  const update = (updates: Partial<AlertTemplate>) =>
    useAlertStore.getState().updateTemplate(template.id, updates)
  const setBackground = (backgroundColor: string) =>
    update({ backgroundColor, textColor: readableTextColor(backgroundColor) })

  const layout = alertLayoutOf(template)
  const bg = template.backgroundColor.toLowerCase()
  const isPreset = ALERT_COLOR_PRESETS.some((c) => c === bg)

  // Overlay themes for the picker, the app-wide overlay default first.
  const customThemes = useThemesStore((s) => s.customThemes)
  const overlayDefaultId = useSettingsStore(
    (s) => s.otherThemeDefaultIds.overlay
  )
  const allThemes = useMemo(
    () => buildThemeRegistry(customThemes),
    [customThemes]
  )
  const { themes: overlayThemes, defaultId: defaultOverlayId } = useMemo(
    () =>
      themesForPicker(
        allThemes,
        "overlay",
        overlayDefaultId ? resolveLegacyThemeId(overlayDefaultId) : null
      ),
    [allThemes, overlayDefaultId]
  )
  const isThemed = template.styleMode === "theme"
  // The theme the output will actually use (undefined → the custom bar).
  const theme = useMemo(
    () => resolveAlertTheme(template, allThemes),
    [template, allThemes]
  )
  const setStyleMode = (styleMode: "custom" | "theme") =>
    update({
      styleMode,
      // Pre-select a theme the first time Theme is chosen so the picker is
      // never empty; keep any earlier choice when switching back and forth.
      themeId:
        styleMode === "theme"
          ? (template.themeId ?? defaultOverlayId)
          : template.themeId,
    })

  const durationSection = (
    <section className="flex flex-col gap-2">
      <SectionLabel>{t("editor.staysOnScreen")}</SectionLabel>
      <div
        role="radiogroup"
        aria-label={t("editor.staysOnScreen")}
        className="flex flex-wrap gap-1 rounded-lg border border-border bg-sunken p-0.5"
      >
        {alertDurationOptions(template.duration).map((d) => (
          <button
            key={d}
            type="button"
            role="radio"
            aria-checked={template.duration === d}
            className={cn(
              "h-7 flex-1 rounded-md px-2 text-xs whitespace-nowrap transition-colors",
              template.duration === d
                ? "bg-accent font-semibold text-foreground"
                : "text-muted-foreground hover:text-foreground"
            )}
            onClick={() => update({ duration: d })}
          >
            {d === 0
              ? t("editor.untilRemoved")
              : t("editor.seconds", { count: d / 1000 })}
          </button>
        ))}
      </div>
    </section>
  )

  return (
    <>
      <div className="flex items-center gap-3 border-b border-border py-3 pr-14 pl-5">
        <Input
          aria-label={t("editor.name")}
          className="h-8 border-transparent bg-transparent px-0 text-base font-semibold shadow-none focus-visible:border-ring focus-visible:px-2 dark:bg-transparent"
          value={template.name}
          onChange={(e) => update({ name: e.target.value })}
        />
      </div>

      <div className="flex max-h-[70vh] flex-col gap-5 overflow-y-auto p-5">
        {theme ? (
          <ThemedAlertPreview
            theme={theme}
            template={template}
            message={template.name}
          />
        ) : (
          <AlertPreview template={template} message={template.name} />
        )}

        <section className="flex flex-col gap-2">
          <SectionLabel>{t("editor.style")}</SectionLabel>
          <SegmentedChoice
            label={t("editor.style")}
            value={isThemed ? "theme" : "custom"}
            options={[
              { value: "custom", label: t("editor.styleCustom") },
              { value: "theme", label: t("editor.styleTheme") },
            ]}
            onChange={setStyleMode}
          />
        </section>

        {isThemed ? (
          <>
            <section className="flex flex-col gap-2">
              <p className="text-[0.6875rem] text-muted-foreground">
                {t("editor.themeHint")}
              </p>
              <div className="grid grid-cols-3 gap-2">
                {overlayThemes.map((th) => {
                  const selected = th.id === theme?.id
                  return (
                    <button
                      key={th.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => update({ themeId: th.id })}
                      className={cn(
                        "flex flex-col gap-1.5 rounded-lg border p-1.5 text-left transition-colors",
                        selected
                          ? "border-primary ring-1 ring-primary"
                          : "border-border hover:border-border-strong"
                      )}
                    >
                      <span
                        className="overflow-hidden rounded-md"
                        style={{ backgroundColor: CONTENT_COLORS.black }}
                      >
                        <ThemeThumbnail theme={th} />
                      </span>
                      <span
                        className={cn(
                          "truncate px-0.5 text-[0.6875rem] font-semibold",
                          selected ? "text-foreground" : "text-muted-foreground"
                        )}
                      >
                        {th.name}
                      </span>
                    </button>
                  )
                })}
              </div>
            </section>
            {durationSection}
          </>
        ) : (
          <>
            <section className="flex flex-col gap-2">
              <SectionLabel>{t("editor.layout")}</SectionLabel>
              <div className="grid grid-cols-4 gap-2">
                {ALERT_LAYOUTS.map((l) => (
                  <LayoutCard
                    key={l}
                    layout={l}
                    label={t(LAYOUT_LABEL_KEYS[l])}
                    selected={layout === l}
                    color={template.backgroundColor}
                    onSelect={() => update(alertLayoutPatch(l))}
                  />
                ))}
              </div>
            </section>

            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
              <section className="flex flex-col gap-2">
                <SectionLabel>{t("editor.colour")}</SectionLabel>
                <div className="flex flex-wrap items-center gap-2">
                  {ALERT_COLOR_PRESETS.map((c, i) => (
                    <button
                      key={c}
                      type="button"
                      aria-label={t(PRESET_NAME_KEYS[i])}
                      aria-pressed={bg === c}
                      className={cn(
                        "size-6 rounded-full ring-offset-2 ring-offset-popover transition-shadow",
                        bg === c
                          ? "ring-2 ring-foreground"
                          : "ring-1 ring-border hover:ring-foreground/50"
                      )}
                      style={{ backgroundColor: c }}
                      onClick={() => setBackground(c)}
                    />
                  ))}
                  <ColorSwatch
                    title={t("editor.customColour")}
                    className={cn(
                      "size-6 rounded-full",
                      !isPreset &&
                        "ring-2 ring-foreground ring-offset-2 ring-offset-popover"
                    )}
                    value={template.backgroundColor}
                    onChange={setBackground}
                  />
                </div>
                <p className="text-[0.6875rem] text-muted-foreground">
                  {t("editor.autoText")}
                </p>
              </section>

              {durationSection}
            </div>

            <section className="rounded-lg border border-border bg-sunken">
              <button
                type="button"
                aria-expanded={textOpen}
                className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left text-xs"
                onClick={() => setTextOpen((o) => !o)}
              >
                <span className="font-semibold text-foreground">
                  {t("editor.text")}
                </span>
                <span className="flex-1 truncate text-muted-foreground">
                  {t("editor.textSummary", { size: template.fontSize })}
                </span>
                <ChevronDownIcon
                  className={cn(
                    "size-3.5 text-muted-foreground transition-transform",
                    textOpen && "rotate-180"
                  )}
                />
              </button>
              {textOpen && (
                <div className="flex flex-col gap-3 border-t border-border px-3.5 py-3">
                  <div className="flex items-center gap-3">
                    <span className="w-20 text-xs text-muted-foreground">
                      {t("editor.textSize")}
                    </span>
                    <Slider
                      aria-label={t("editor.textSize")}
                      className="flex-1"
                      value={[template.fontSize]}
                      min={12}
                      max={120}
                      step={1}
                      onValueChange={([v]) => update({ fontSize: v })}
                    />
                    <span className="w-10 text-right font-mono text-xs text-foreground">
                      {template.fontSize}
                    </span>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="w-20 text-xs text-muted-foreground">
                      {t("editor.textColour")}
                    </span>
                    <ColorSwatch
                      className="size-6"
                      value={template.textColor}
                      onChange={(textColor) => update({ textColor })}
                    />
                    <Button
                      variant="ghost"
                      size="xs"
                      className="text-muted-foreground"
                      onClick={() =>
                        update({
                          textColor: readableTextColor(
                            template.backgroundColor
                          ),
                        })
                      }
                    >
                      {t("editor.autoTextReset")}
                    </Button>
                  </div>
                </div>
              )}
            </section>
          </>
        )}
      </div>

      <div className="flex items-center justify-between border-t border-border px-5 py-3">
        <Button
          variant="ghost"
          size="sm"
          className="text-danger-text hover:text-danger-text"
          onClick={() => {
            useAlertStore.getState().deleteTemplate(template.id)
            onClose()
          }}
        >
          <TrashIcon className="size-3.5" />
          {t("editor.delete")}
        </Button>
        <Button size="sm" className="px-5" onClick={onClose}>
          {t("editor.done")}
        </Button>
      </div>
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

/** A layout choice drawn as a tiny output frame with the bar where it lands. */
function LayoutCard({
  layout,
  label,
  selected,
  color,
  onSelect,
}: {
  layout: AlertLayout
  label: string
  selected: boolean
  color: string
  onSelect: () => void
}) {
  const bar =
    layout === "top-banner"
      ? "inset-x-0 top-0 h-[18%]"
      : layout === "bottom-banner"
        ? "inset-x-0 bottom-0 h-[18%]"
        : layout === "lower-third"
          ? "inset-x-0 bottom-0 h-1/3"
          : "inset-0"
  return (
    <button
      type="button"
      aria-pressed={selected}
      className={cn(
        "flex flex-col gap-1.5 rounded-lg border p-1.5 text-left text-[0.6875rem] font-semibold transition-colors",
        selected
          ? "border-primary bg-primary/10 text-foreground"
          : "border-border text-muted-foreground hover:border-foreground/30 hover:text-foreground"
      )}
      onClick={onSelect}
    >
      <span className="relative aspect-video w-full overflow-hidden rounded-sm bg-sunken">
        <span
          className={cn("absolute", bar, !selected && "bg-muted-foreground/40")}
          style={selected ? { backgroundColor: color } : undefined}
        />
      </span>
      {label}
    </button>
  )
}

/** A small two-way radio group in the editor's segmented style. */
function SegmentedChoice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: T
  options: { value: T; label: string }[]
  onChange: (value: T) => void
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="flex gap-1 rounded-lg border border-border bg-sunken p-0.5"
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          className={cn(
            "h-7 flex-1 rounded-md px-2 text-xs whitespace-nowrap transition-colors",
            value === o.value
              ? "bg-accent font-semibold text-foreground"
              : "text-muted-foreground hover:text-foreground"
          )}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}
