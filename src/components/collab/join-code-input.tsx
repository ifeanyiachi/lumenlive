import { useState } from "react"

import { JOIN_CODE_LENGTH, joinCodeInput } from "@/lib/collab"
import { cn } from "@/lib/utils"

/**
 * Six boxes for the join code. A single transparent input sits over the
 * boxes and does the typing, pasting and accessibility; the boxes only
 * draw what it holds, with the next empty box highlighted while focused.
 */
export function JoinCodeInput({
  id,
  value,
  onChange,
  onSubmit,
  label,
  invalid = false,
}: {
  id: string
  value: string
  onChange: (value: string) => void
  onSubmit?: () => void
  label: string
  invalid?: boolean
}) {
  const [focused, setFocused] = useState(false)
  const current = Math.min(value.length, JOIN_CODE_LENGTH - 1)

  return (
    <div className="relative inline-flex gap-1.5">
      {Array.from({ length: JOIN_CODE_LENGTH }, (_, i) => (
        <span
          key={i}
          aria-hidden
          className={cn(
            "grid h-11 w-9 place-items-center rounded-lg border bg-background font-mono text-lg text-foreground tabular-nums transition-colors",
            i === JOIN_CODE_LENGTH / 2 && "ml-2",
            invalid && "border-destructive/60",
            focused && i === current && "border-primary ring-3 ring-ring/30"
          )}
        >
          {value[i] ?? ""}
        </span>
      ))}
      <input
        id={id}
        value={value}
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={JOIN_CODE_LENGTH + 1}
        aria-label={label}
        aria-invalid={invalid || undefined}
        onChange={(e) => onChange(joinCodeInput(e.target.value))}
        onKeyDown={(e) => e.key === "Enter" && onSubmit?.()}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        className="absolute inset-0 cursor-text opacity-0"
      />
    </div>
  )
}
