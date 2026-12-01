import { LayersIcon, PlusIcon } from "lucide-react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { usePresentationStore } from "@/stores/presentation-store"
import { findTextRole } from "@/lib/theme/model/roles"
import { overlayMessagePlaceholder } from "@/lib/theme/templates"
import type {
  SlideBackground,
  SlideElement,
  SlideTextElement,
} from "@/types/slide"
import {
  ThemePanelShell,
  Section,
  ColorRow,
  SizeRow,
  WeightRow,
  AlignRow,
  SelectElementHint,
} from "./_shared"
import { patchElement } from "./helpers"

/**
 * Append a `role:"body"` message box to the draft. `addElement` records the one
 * undo snapshot and selects the new box; the follow-up patch turns that default
 * text element into the message placeholder in place.
 */
function addMessageBox() {
  const store = usePresentationStore.getState()
  store.addElement()
  const id = usePresentationStore.getState().selectedElementId
  if (!id) return
  const { id: _id, ...placeholder } = overlayMessagePlaceholder(id)
  store.updateDraftElement(id, placeholder)
}

/**
 * Overlay / Lower-third theme controls (themeredo.md, Phase 3). An overlay
 * composites over live output, so its one hard requirement is a transparent
 * background — this panel leads with that invariant and offers a one-click fix
 * when it drifts. Overlays are also the look of themed alerts, so it surfaces the
 * title/message boxes an alert fills, and can add a message box to an overlay
 * made before alerts could use one.
 */
export function OverlayThemeProperties({
  background,
  elements,
}: {
  background: SlideBackground
  elements: SlideElement[]
}) {
  const { t } = useTranslation("slides")
  const isTransparent = background.type === "transparent"
  const title = findTextRole(elements, "title")
  const body = findTextRole(elements, "body")

  return (
    <ThemePanelShell
      title={t("themeProperties.overlayTheme")}
      icon={<LayersIcon className="size-3.5" />}
    >
      <Section label={t("themeProperties.compositing")}>
        {isTransparent ? (
          <p className="text-[0.6875rem] leading-relaxed text-muted-foreground">
            {t("themeProperties.overlayTransparent")}
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="rounded-md border border-warning/40 bg-warning/10 p-2 text-[0.6875rem] text-warning-text dark:text-warning-text">
              {t("themeProperties.overlayOpaque")}
            </p>
            <Button
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              onClick={() =>
                usePresentationStore
                  .getState()
                  .updateDraftSlide({ background: { type: "transparent" } })
              }
            >
              {t("themeProperties.makeTransparent")}
            </Button>
          </div>
        )}
      </Section>
      <Section label={t("themeProperties.alertText")}>
        <p className="text-[0.6875rem] leading-relaxed text-muted-foreground">
          {t("themeProperties.alertTextHint")}
        </p>
        {!body && (
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            onClick={addMessageBox}
          >
            <PlusIcon className="size-3.5" />
            {t("themeProperties.addMessageBox")}
          </Button>
        )}
      </Section>
      {title && (
        <TextRoleSection label={t("themeProperties.title")} el={title} />
      )}
      {body && (
        <TextRoleSection label={t("themeProperties.message")} el={body} />
      )}
      <SelectElementHint />
    </ThemePanelShell>
  )
}

/** Typography for one alert placeholder (the same rows the song panel uses). */
function TextRoleSection({
  label,
  el,
}: {
  label: string
  el: SlideTextElement
}) {
  const { t } = useTranslation("slides")
  return (
    <Section label={label}>
      <SizeRow
        label={t("timerProperties.size")}
        value={el.fontSize}
        onChange={(v) => patchElement(el.id, { fontSize: v })}
        max={160}
      />
      <WeightRow
        value={el.fontWeight}
        onChange={(v) => patchElement(el.id, { fontWeight: v })}
      />
      <ColorRow
        label={t("properties.color")}
        value={el.color}
        onChange={(v) => patchElement(el.id, { color: v })}
      />
      <AlignRow
        value={el.horizontalAlign}
        onChange={(v) => patchElement(el.id, { horizontalAlign: v })}
      />
    </Section>
  )
}
