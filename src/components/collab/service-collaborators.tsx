import { UsersIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover"
import { Switch } from "@/components/ui/switch"
import { isExcludedForService, isFollowing } from "@/lib/collab"
import { useCollabStore } from "@/stores/collab-store"
import { useScheduleStore } from "@/stores/schedule-store"

/**
 * Schedule panel → "Collaborators for this service": choose which known
 * devices may join while this schedule is the active service. Lets the host
 * plan ahead ("the media PC sits out next Sunday") from the schedule itself.
 * Hidden until at least one device has joined this machine, and on schedules
 * followed from someone else's session.
 */

function DeviceToggle({
  scheduleId,
  deviceId,
}: {
  scheduleId: string
  deviceId: string
}) {
  const { t } = useTranslation("settings")
  const device = useCollabStore((s) =>
    s.policy.devices.find((d) => d.deviceId === deviceId)
  )
  const excluded = useScheduleStore((s) =>
    isExcludedForService(
      s.schedules.find((sc) => sc.id === scheduleId),
      deviceId
    )
  )
  if (!device) return null

  return (
    <label className="flex items-center justify-between gap-3 px-3 py-2">
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-xs text-foreground">
          {device.name || t("collaboration.devices.unnamed")}
        </span>
        <span className="truncate text-[0.625rem] text-muted-foreground">
          {[
            device.userName,
            t(`collaboration.roles.${device.role}`),
            device.blocked && t("collaboration.devices.blockedBadge"),
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </span>
      <Switch
        checked={!excluded && !device.blocked}
        disabled={device.blocked}
        onCheckedChange={(allowed) =>
          useScheduleStore
            .getState()
            .setDeviceExcludedForService(scheduleId, deviceId, !allowed)
        }
        aria-label={device.name}
      />
    </label>
  )
}

export function ServiceCollaboratorsButton({
  scheduleId,
}: {
  scheduleId: string
}) {
  const { t } = useTranslation("settings")
  // Joined into a string so the selector result is stable between renders.
  const deviceIds = useCollabStore((s) =>
    s.policy.devices.map((d) => d.deviceId).join("\n")
  )
  const following = useScheduleStore((s) =>
    isFollowing(s.schedules.find((sc) => sc.id === scheduleId))
  )
  const excludedCount = useScheduleStore(
    (s) =>
      s.schedules.find((sc) => sc.id === scheduleId)?.excludedDeviceIds
        ?.length ?? 0
  )
  if (!deviceIds || following) return null

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          title={t("collaboration.service.button")}
          aria-label={t("collaboration.service.button")}
          className="relative"
        >
          <UsersIcon className="size-3.5" />
          {excludedCount > 0 && (
            <span className="absolute top-1 right-1 size-1.5 rounded-full bg-primary" />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-0">
        <PopoverHeader className="px-3 pt-3">
          <PopoverTitle className="text-xs">
            {t("collaboration.service.title")}
          </PopoverTitle>
          <PopoverDescription className="text-[0.625rem]">
            {t("collaboration.service.description")}
          </PopoverDescription>
        </PopoverHeader>
        <div className="flex max-h-72 flex-col divide-y overflow-y-auto">
          {deviceIds.split("\n").map((id) => (
            <DeviceToggle key={id} scheduleId={scheduleId} deviceId={id} />
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}
