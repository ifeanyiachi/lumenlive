import type { ReactNode } from "react"

import { cn } from "@/lib/utils"

/**
 * Layout pieces shared by the Settings → Collaboration screens, so the host
 * and join flows use one set of spacing and type sizes.
 */

export function SectionLabel({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <span
      className={cn(
        "text-[0.6875rem] font-medium tracking-wider text-muted-foreground uppercase",
        className
      )}
    >
      {children}
    </span>
  )
}

/** A bordered card whose children are rows separated by dividers. */
export function SettingsGroup({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col divide-y rounded-xl border bg-card">
      {children}
    </div>
  )
}

/** One setting: title and description on the left, its control on the right. */
export function SettingRow({
  title,
  description,
  children,
}: {
  title: ReactNode
  description?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
      <div className="flex min-w-0 flex-1 basis-56 flex-col gap-0.5">
        <span className="text-[0.8125rem] font-medium text-foreground">
          {title}
        </span>
        {description && (
          <p className="text-xs leading-relaxed text-muted-foreground">
            {description}
          </p>
        )}
      </div>
      {children}
    </div>
  )
}

/** Green pulsing dot while live; a muted dot otherwise. */
export function StatusDot({ live }: { live: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "size-2 shrink-0 rounded-full",
        live
          ? "bg-success ring-4 ring-success/20 motion-safe:animate-pulse"
          : "bg-muted-foreground/60"
      )}
    />
  )
}

/** Small rounded label for a state, e.g. "Visible on the network". */
export function StatusChip({
  children,
  tone = "neutral",
}: {
  children: ReactNode
  tone?: "neutral" | "positive" | "warning"
}) {
  return (
    <span
      className={cn(
        "inline-flex h-6 items-center gap-1.5 rounded-full border px-2.5 text-[0.6875rem] whitespace-nowrap [&_svg]:size-3",
        tone === "neutral" && "bg-muted/40 text-muted-foreground",
        tone === "positive" &&
          "border-success/35 bg-success/10 text-success-text",
        tone === "warning" &&
          "border-warning/35 bg-warning/10 text-warning-text"
      )}
    >
      {children}
    </span>
  )
}
