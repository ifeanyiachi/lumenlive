import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { COHOST_ASSIGNABLE_ROLES } from "@/lib/collab"
import { useCollabSessionStore } from "@/stores/collab-session-store"
import type { AdminDevice } from "@/types/collab-session"
import type { CollabRole } from "@/types/collab"

/**
 * Co-host controls on a collaborator's machine: answer join requests and
 * manage devices for the host. Every button only *asks* the host, which
 * re-checks the request; the list refreshes from the host's next update.
 */

const act = useCollabSessionStore.getState

function DeviceLine({ device }: { device: AdminDevice }) {
  const { t } = useTranslation("settings")
  const locked = !device.manageable

  return (
    <div className="flex flex-col gap-1.5 px-3 py-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-xs text-foreground">
            {device.name || t("collaboration.devices.unnamed")}
          </span>
          <span className="truncate text-[0.625rem] text-muted-foreground">
            {[
              device.userName,
              device.connected
                ? t("collaboration.devices.connected")
                : t("collaboration.cohost.offline"),
              device.blocked && t("collaboration.devices.blockedBadge"),
              !device.blocked &&
                device.excluded &&
                t("collaboration.devices.removedBadge"),
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </div>
        {locked ? (
          <span className="shrink-0 text-[0.625rem] text-muted-foreground">
            {t(`collaboration.roles.${device.role}`)}
          </span>
        ) : (
          <Select
            value={device.role}
            onValueChange={(role) =>
              void act().cohostAction({
                type: "setRole",
                deviceId: device.deviceId,
                role: role as CollabRole,
              })
            }
          >
            <SelectTrigger
              size="sm"
              className="w-28 text-xs"
              aria-label={t("collaboration.devices.role")}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {COHOST_ASSIGNABLE_ROLES.map((role) => (
                <SelectItem key={role} value={role} className="text-xs">
                  {t(`collaboration.roles.${role}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>
      {!locked && (
        <div className="flex flex-wrap gap-1.5">
          <Button
            variant="outline"
            size="xs"
            disabled={device.blocked}
            onClick={() =>
              void act().cohostAction({
                type: "setExcluded",
                deviceId: device.deviceId,
                excluded: !device.excluded,
              })
            }
          >
            {device.excluded
              ? t("collaboration.devices.allowForService")
              : t("collaboration.devices.removeForService")}
          </Button>
          <Button
            variant={device.blocked ? "outline" : "destructive"}
            size="xs"
            onClick={() =>
              void act().cohostAction({
                type: "setBlocked",
                deviceId: device.deviceId,
                blocked: !device.blocked,
              })
            }
          >
            {device.blocked
              ? t("collaboration.devices.unblock")
              : t("collaboration.devices.block")}
          </Button>
        </div>
      )}
    </div>
  )
}

export function CohostPanel() {
  const { t } = useTranslation("settings")
  const admin = useCollabSessionStore((s) => s.client?.admin ?? null)
  if (!admin) return null

  return (
    <div className="flex flex-col gap-2">
      <span className="text-[0.625rem] font-medium tracking-wider text-muted-foreground uppercase">
        {t("collaboration.cohost.title")}
      </span>
      <p className="text-[0.625rem] leading-relaxed text-muted-foreground">
        {admin.serviceName
          ? t("collaboration.cohost.description", { name: admin.serviceName })
          : t("collaboration.cohost.descriptionNoService")}
      </p>

      {admin.approvals.length > 0 && (
        <div className="flex flex-col divide-y rounded-md border border-primary/40">
          {admin.approvals.map((req) => (
            <div
              key={req.connId}
              className="flex items-center justify-between gap-3 px-3 py-2"
            >
              <span className="min-w-0 truncate text-xs text-foreground">
                {t("collaboration.hosting.wantsToJoin", {
                  name: req.userName
                    ? `${req.deviceName} (${req.userName})`
                    : req.deviceName,
                })}
              </span>
              <div className="flex shrink-0 gap-1.5">
                <Button
                  size="xs"
                  onClick={() =>
                    void act().cohostAction({
                      type: "approve",
                      connId: req.connId,
                    })
                  }
                >
                  {t("collaboration.hosting.approve")}
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() =>
                    void act().cohostAction({
                      type: "decline",
                      connId: req.connId,
                    })
                  }
                >
                  {t("collaboration.hosting.decline")}
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {admin.devices.length > 0 && (
        <div className="flex flex-col divide-y rounded-md border">
          {admin.devices.map((d) => (
            <DeviceLine key={d.deviceId} device={d} />
          ))}
        </div>
      )}
    </div>
  )
}
