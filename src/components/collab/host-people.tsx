import { memo } from "react"
import { MoreHorizontalIcon, ZapIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import * as collab from "@/lib/collab"
import { cn } from "@/lib/utils"
import { useCollabSessionStore } from "@/stores/collab-session-store"
import { useCollabStore } from "@/stores/collab-store"
import { useScheduleStore } from "@/stores/schedule-store"
import type { CollabRole } from "@/types/collab"

import { StatusChip } from "./settings-parts"

/**
 * Host screen → People tab: devices waiting at the door, then every device
 * this machine knows, connected ones first. Each row shows the role picker;
 * the rarer actions (urgent push, remove for this service, block, forget)
 * sit behind a ⋯ menu so the list stays readable.
 */

const ROLES: readonly CollabRole[] = ["viewer", "editor", "operator", "cohost"]

const AVATAR_TONE: Record<CollabRole, string> = {
  viewer: "bg-muted text-muted-foreground",
  editor: "bg-category-5/20 text-foreground",
  operator: "bg-primary/15 text-primary",
  cohost: "bg-category-7/25 text-foreground",
}

function formatLastSeen(
  lastSeenAt: number | null,
  locale: string,
  never: string
): string {
  if (lastSeenAt === null) return never
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(lastSeenAt)
}

/** New devices asking to join; approve or decline each. */
export function JoinRequests() {
  const { t } = useTranslation("settings")
  const approvals = useCollabSessionStore((s) => s.host?.approvals ?? null)
  if (!approvals || approvals.length === 0) return null

  return (
    <div className="flex flex-col gap-2">
      {approvals.map((req) => (
        <div
          key={req.connId}
          className="flex flex-wrap items-center gap-3 rounded-lg border border-warning/40 bg-warning/10 px-3.5 py-2.5"
        >
          <span className="size-2 shrink-0 rounded-full bg-warning" />
          <span className="min-w-0 flex-1 text-[0.8125rem] text-foreground">
            {t("collaboration.hosting.wantsToJoin", {
              name: req.userName
                ? `${req.deviceName} (${req.userName})`
                : req.deviceName,
            })}
          </span>
          <div className="flex shrink-0 gap-1.5">
            <Button
              size="sm"
              onClick={() =>
                void useCollabSessionStore.getState().approveJoin(req.connId)
              }
            >
              {t("collaboration.hosting.approve")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                void useCollabSessionStore.getState().declineJoin(req.connId)
              }
            >
              {t("collaboration.hosting.decline")}
            </Button>
          </div>
        </div>
      ))}
    </div>
  )
}

const DeviceRow = memo(function DeviceRow({
  deviceId,
  connected,
  activeScheduleId,
}: {
  deviceId: string
  connected: boolean
  activeScheduleId: string | null
}) {
  const { t, i18n } = useTranslation("settings")
  const device = useCollabStore((s) => collab.findDevice(s.policy, deviceId))
  const urgentPushEnabled = useCollabStore((s) => s.policy.urgentPushEnabled)
  const excluded = useScheduleStore((s) =>
    collab.isExcludedForService(
      s.schedules.find((sc) => sc.id === activeScheduleId),
      deviceId
    )
  )
  if (!device) return null

  const store = useCollabStore.getState
  const name = device.name || t("collaboration.devices.unnamed")
  const online = connected && !device.blocked
  const status = device.blocked
    ? t("collaboration.devices.blockedBadge")
    : excluded
      ? t("collaboration.devices.removedBadge")
      : connected
        ? t("collaboration.devices.connected")
        : t("collaboration.devices.lastSeen", {
            when: formatLastSeen(
              device.lastSeenAt,
              i18n.language,
              t("collaboration.devices.never")
            ),
          })

  return (
    <div className="flex items-center gap-3 px-3.5 py-2.5">
      <span
        className={cn(
          "relative grid size-8 shrink-0 place-items-center rounded-lg text-xs font-semibold",
          AVATAR_TONE[device.role],
          !online && "opacity-55"
        )}
        aria-hidden
      >
        {collab.deviceInitials(device.name, device.userName)}
        {online && (
          <span className="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-card bg-success" />
        )}
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <span
          className={cn(
            "flex items-center gap-2 truncate text-[0.8125rem] font-medium text-foreground",
            !online && "text-foreground/70"
          )}
        >
          <span className="truncate">{name}</span>
          {device.urgentPush &&
            device.role === "operator" &&
            urgentPushEnabled && (
              <StatusChip tone="warning">
                <ZapIcon />
                {t("collaboration.devices.urgent")}
              </StatusChip>
            )}
        </span>
        <span
          className={cn(
            "truncate text-xs text-muted-foreground",
            device.blocked && "text-destructive"
          )}
        >
          {[device.userName, status].filter(Boolean).join(" · ")}
        </span>
      </div>
      <Select
        value={device.role}
        disabled={device.blocked}
        onValueChange={(v) => store().setDeviceRole(deviceId, v as CollabRole)}
      >
        <SelectTrigger
          size="sm"
          className="w-28 shrink-0 text-xs"
          aria-label={t("collaboration.devices.role")}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {ROLES.map((role) => (
            <SelectItem key={role} value={role} className="text-xs">
              {t(`collaboration.roles.${role}`)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("collaboration.devices.more", { name })}
          >
            <MoreHorizontalIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuCheckboxItem
            checked={device.urgentPush}
            disabled={!urgentPushEnabled || device.role !== "operator"}
            onCheckedChange={(v) => store().setDeviceUrgentPush(deviceId, v)}
            className="text-xs"
          >
            {t("collaboration.devices.urgent")}
          </DropdownMenuCheckboxItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            disabled={!activeScheduleId || device.blocked}
            onSelect={() =>
              activeScheduleId &&
              useScheduleStore
                .getState()
                .setDeviceExcludedForService(
                  activeScheduleId,
                  deviceId,
                  !excluded
                )
            }
            className="text-xs"
          >
            {excluded
              ? t("collaboration.devices.allowForService")
              : t("collaboration.devices.removeForService")}
          </DropdownMenuItem>
          <DropdownMenuItem
            variant={device.blocked ? "default" : "destructive"}
            onSelect={() => store().setDeviceBlocked(deviceId, !device.blocked)}
            className="text-xs"
          >
            {device.blocked
              ? t("collaboration.devices.unblock")
              : t("collaboration.devices.block")}
          </DropdownMenuItem>
          {!device.blocked && (
            <DropdownMenuItem
              onSelect={() => store().forgetDevice(deviceId)}
              className="text-xs"
            >
              {t("collaboration.devices.forget")}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
})

/** Every known device, connected first; see `orderDevicesForList`. */
export function DevicesList() {
  const { t } = useTranslation("settings")
  // Joined into strings so each selector result is stable between renders:
  // the list re-renders when a device is added, forgotten, blocked or
  // connects, not on every policy change.
  const deviceKey = useCollabStore((s) =>
    s.policy.devices.map((d) => `${d.deviceId}:${d.blocked ? 1 : 0}`).join("\n")
  )
  const connectedKey = useCollabSessionStore(
    (s) =>
      s.host?.peers
        .filter((p) => p.status === "accepted")
        .map((p) => p.deviceId)
        .join("\n") ?? ""
  )
  const activeScheduleId = useScheduleStore((s) => s.activeScheduleId)
  const activeScheduleName = useScheduleStore(
    (s) => s.schedules.find((sc) => sc.id === s.activeScheduleId)?.name ?? null
  )

  if (!deviceKey) {
    return (
      <div className="rounded-xl border border-dashed p-6 text-center text-xs text-muted-foreground">
        {t("collaboration.devices.empty")}
      </div>
    )
  }

  const connected = new Set(connectedKey ? connectedKey.split("\n") : [])
  const ids = collab.orderDevicesForList(
    useCollabStore.getState().policy.devices,
    connected
  )

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col divide-y rounded-xl border bg-card">
        {ids.map((id) => (
          <DeviceRow
            key={id}
            deviceId={id}
            connected={connected.has(id)}
            activeScheduleId={activeScheduleId}
          />
        ))}
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {activeScheduleName
          ? t("collaboration.devices.serviceHint", { name: activeScheduleName })
          : t("collaboration.devices.noActiveService")}
      </p>
    </div>
  )
}
