import { memo } from "react"
import type { AlertTemplate } from "@/types/alert"
import { alertBarLayout } from "@/lib/broadcast-output/overlays"
import { DESIGN_WIDTH } from "@/lib/canvas-constants"
import { CONTENT_COLORS } from "@/lib/content-colors"
import { cn } from "@/lib/utils"

/**
 * A 16:9 mock of the audience output with one alert on it. Geometry comes from
 * the same `alertBarLayout` the output painter uses, and the font size is
 * expressed in container-width units (`cqw`) so the bar and its text scale
 * together at any preview width without measuring the DOM.
 */
export const AlertPreview = memo(function AlertPreview({
  template,
  message,
  className,
}: {
  template: AlertTemplate
  message: string
  className?: string
}) {
  const { heightFrac, top, fullscreen } = alertBarLayout(template)
  return (
    <div
      aria-hidden
      className={cn(
        "relative aspect-video w-full overflow-hidden rounded-md border border-border",
        className
      )}
      style={{
        containerType: "inline-size",
        backgroundColor: CONTENT_COLORS.black,
      }}
    >
      <div
        className="absolute inset-x-0 flex items-center justify-center px-[2cqw] font-semibold"
        style={{
          ...(fullscreen
            ? { top: 0, bottom: 0 }
            : top
              ? { top: 0, height: `${heightFrac * 100}%` }
              : { bottom: 0, height: `${heightFrac * 100}%` }),
          backgroundColor: template.backgroundColor,
          color: template.textColor,
          fontFamily: "Inter, sans-serif",
          fontSize: `${(template.fontSize / DESIGN_WIDTH) * 100}cqw`,
        }}
      >
        <span className="truncate">{message || template.name}</span>
      </div>
    </div>
  )
})
