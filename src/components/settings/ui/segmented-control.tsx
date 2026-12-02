import { ToggleGroup } from "radix-ui"

import { cn } from "@/lib/utils"

export interface SegmentedOption<T extends string> {
  value: T
  label: string
  /** Colours the selected segment, for choices that carry a meaning. */
  tone?: "positive" | "warning" | "danger"
}

const TONE_ON: Record<NonNullable<SegmentedOption<string>["tone"]>, string> = {
  positive:
    "data-[state=on]:bg-success/15 data-[state=on]:text-success-text data-[state=on]:ring-success/40",
  warning:
    "data-[state=on]:bg-warning/15 data-[state=on]:text-warning-text data-[state=on]:ring-warning/40",
  danger:
    "data-[state=on]:bg-destructive/15 data-[state=on]:text-destructive data-[state=on]:ring-destructive/40",
}

/**
 * A row of mutually exclusive choices that are all visible at once, for
 * settings with two or three short options where a dropdown would hide the
 * alternatives. Built on Radix ToggleGroup for arrow-key navigation; a click
 * on the selected segment keeps it selected rather than clearing the value.
 */
export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  label,
  className,
}: {
  value: T
  options: readonly SegmentedOption<T>[]
  onChange: (value: T) => void
  label: string
  className?: string
}) {
  return (
    <ToggleGroup.Root
      type="single"
      value={value}
      onValueChange={(v) => v && onChange(v as T)}
      aria-label={label}
      className={cn(
        "inline-flex shrink-0 flex-wrap gap-0.5 rounded-lg border bg-muted/40 p-0.5",
        className
      )}
    >
      {options.map((option) => (
        <ToggleGroup.Item
          key={option.value}
          value={option.value}
          className={cn(
            "rounded-md px-2.5 py-1 text-xs whitespace-nowrap text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50",
            "data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-sm data-[state=on]:ring-1 data-[state=on]:ring-border",
            option.tone && TONE_ON[option.tone]
          )}
        >
          {option.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  )
}
