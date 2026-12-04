import { useRef, useEffect } from "react"
import { useTranslation } from "react-i18next"
import { CheckIcon } from "lucide-react"
import { renderSlide } from "@/lib/slide-renderer"
import { getSlideImageCache, ensureSlideImages } from "@/lib/slide-image-cache"
import type { Presentation } from "@/types/slide"
import { cn } from "@/lib/utils"

export function PresentationCard({
  presentation,
  selected,
  checked,
  onSelect,
  onToggleCheck,
  onEdit,
}: {
  presentation: Presentation
  selected: boolean
  checked: boolean
  onSelect: (shiftKey: boolean) => void
  onToggleCheck: (shiftKey: boolean) => void
  onEdit: () => void
}) {
  const { t } = useTranslation("slides")
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || presentation.slides.length === 0) return
    const ctx = canvas.getContext("2d")
    if (!ctx) return
    const paint = () => {
      canvas.width = 384
      canvas.height = 216
      renderSlide(ctx, presentation.slides[0], 384, 216, getSlideImageCache())
    }
    paint()
    const slide = presentation.slides[0]
    if (slide.background.type === "image") {
      ensureSlideImages(slide.background.imageUrl, paint)
    }
  }, [presentation])

  return (
    <button
      type="button"
      className={cn(
        "group relative flex flex-col overflow-hidden rounded-lg border bg-card text-left transition-all",
        selected
          ? "border-primary ring-1 ring-primary/30"
          : "border-border hover:border-muted-foreground/30"
      )}
      onClick={(e) => onSelect(e.shiftKey)}
      onDoubleClick={onEdit}
    >
      {/* Checkbox — same affordance as the media library cards. */}
      <div
        role="checkbox"
        aria-checked={checked}
        aria-label={presentation.name}
        onClick={(e) => {
          e.stopPropagation()
          onToggleCheck(e.shiftKey)
        }}
        // Rapid toggling must not open the editor.
        onDoubleClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === " " || e.key === "Enter") {
            e.preventDefault()
            e.stopPropagation()
            onToggleCheck(e.shiftKey)
          }
        }}
        tabIndex={0}
        className={cn(
          "absolute top-1.5 left-1.5 z-10 flex size-5 items-center justify-center rounded border transition-all",
          checked
            ? "border-primary bg-primary text-primary-foreground"
            : "border-foreground/60 bg-sunken/30 text-transparent opacity-0 group-hover:opacity-100"
        )}
      >
        <CheckIcon className="size-3" strokeWidth={3} />
      </div>
      <div className="aspect-video w-full overflow-hidden bg-muted">
        <canvas
          ref={canvasRef}
          className="size-full object-contain"
          style={{ aspectRatio: "16/9" }}
        />
      </div>
      <div className="flex items-center gap-2 p-2">
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
          {presentation.name}
        </span>
        <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[0.625rem] text-muted-foreground">
          {presentation.slides.length}{" "}
          {t("card.slideCount", { count: presentation.slides.length })}
        </span>
      </div>
    </button>
  )
}
