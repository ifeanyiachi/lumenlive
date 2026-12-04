import { useTranslation } from "react-i18next"
import { RefreshCwIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import { useBroadcastStore } from "@/stores"

/**
 * Sync button shared by the Program preview and Live display monitors. One
 * press snaps every operator monitor to the live output's current position and
 * play state (see `syncMonitors` / `useMonitorSync`); the audience output itself
 * is never moved. Pass `onClick` to replace that behavior (the Live display's
 * YouTube monitor syncs to the Program preview instead).
 */
export function MonitorSyncButton({
  size = "md",
  disabled,
  className,
  onClick,
}: {
  size?: "sm" | "md"
  disabled?: boolean
  className?: string
  onClick?: () => void
}) {
  const { t } = useTranslation("panels")
  return (
    <button
      type="button"
      onClick={onClick ?? (() => useBroadcastStore.getState().syncMonitors())}
      disabled={disabled}
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full bg-foreground/90 text-primary-foreground transition-colors hover:bg-foreground disabled:opacity-50",
        size === "sm" ? "size-5" : "size-6",
        className
      )}
      title={t("liveMedia.sync")}
      aria-label={t("liveMedia.sync")}
    >
      <RefreshCwIcon className={size === "sm" ? "size-3" : "size-3.5"} />
    </button>
  )
}
