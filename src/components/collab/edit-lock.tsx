import { LockIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"

/** "Ada is editing this item" with an optional "Take over". */
export function EditLockBanner({
  holderName,
  canTakeOver,
  onTakeOver,
}: {
  holderName: string | null
  canTakeOver: boolean
  onTakeOver: () => void
}) {
  const { t } = useTranslation("settings")
  if (!holderName) return null
  return (
    <div
      role="status"
      className="flex items-center gap-2 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-xs text-foreground"
    >
      <LockIcon className="size-3.5 shrink-0 text-warning-text" aria-hidden />
      <span className="min-w-0 flex-1">
        {t("collaboration.lock.heldBy", { name: holderName })}
      </span>
      {canTakeOver && (
        <Button variant="outline" size="xs" onClick={onTakeOver}>
          {t("collaboration.lock.takeOver")}
        </Button>
      )}
    </div>
  )
}
