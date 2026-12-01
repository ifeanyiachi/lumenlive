import { memo } from "react"
import { RefreshCwIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import * as collab from "@/lib/collab"
import { cn } from "@/lib/utils"
import { useCollabLiveStore } from "@/stores/collab-live-store"
import { useCollabStore } from "@/stores/collab-store"
import {
  canUseCollaboration,
  useCollabSessionStore,
} from "@/stores/collab-session-store"
import { useEntitlementsStore } from "@/stores/entitlements-store"
import { useScheduleStore } from "@/stores/schedule-store"
import type {
  CollabRole,
  EditingMode,
  GoLiveCategory,
  GoLiveRule,
  LiveEditingMode,
} from "@/types/collab"

import { ActivityLog } from "@/components/collab/activity-log"
import { HostingCard } from "@/components/collab/hosting-card"
import { SharedFolderRow } from "@/components/collab/shared-folder-row"
import { JoinCard } from "@/components/collab/join-card"
import { NetworkCheck } from "@/components/collab/network-check"

import { ToggleCard } from "../ui/toggle-card"

/**
 * Settings → Collaboration: host or join a session from this machine, and the
 * host's policy for volunteers who join it over the local network. Each
 * group is its own leaf so a change to one control doesn't re-render the
 * rest.
 */

const ROLES: readonly CollabRole[] = ["viewer", "editor", "operator", "cohost"]
const RULES: readonly GoLiveRule[] = ["allowed", "approval", "blocked"]
const TIMEOUT_CHOICES = [5, 10, 15, 30, 60, 120] as const

function GroupLabel({ children }: { children: React.ReactNode }) {
  return (
    <label className="text-xs font-medium tracking-wider text-muted-foreground uppercase">
      {children}
    </label>
  )
}

/** Bordered radio card list, matching the Language section's look. */
function RadioCards<T extends string>({
  name,
  value,
  options,
  onChange,
  label,
}: {
  name: string
  value: T
  options: readonly { value: T; title: string; description: string }[]
  onChange: (value: T) => void
  label: string
}) {
  return (
    <RadioGroup
      value={value}
      onValueChange={(v) => onChange(v as T)}
      aria-label={label}
      className="gap-2"
    >
      {options.map((option) => (
        <label
          key={option.value}
          htmlFor={`${name}-${option.value}`}
          className={cn(
            "flex cursor-pointer items-start gap-2 rounded-md border px-3 py-2.5 transition-colors hover:bg-muted/60",
            value === option.value && "border-primary bg-primary/5"
          )}
        >
          <RadioGroupItem
            id={`${name}-${option.value}`}
            value={option.value}
            className="mt-0.5"
          />
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="text-xs font-medium text-foreground">
              {option.title}
            </span>
            <span className="text-[0.625rem] leading-relaxed text-muted-foreground">
              {option.description}
            </span>
          </span>
        </label>
      ))}
    </RadioGroup>
  )
}

function SessionGroup() {
  const { t } = useTranslation("settings")
  const sessionName = useCollabStore((s) => s.policy.sessionName)
  const joinCode = useCollabStore((s) => s.policy.joinCode)
  const discoverable = useCollabStore((s) => s.policy.discoverable)
  const requireApproval = useCollabStore(
    (s) => s.policy.requireApprovalForNewDevices
  )
  const update = useCollabStore((s) => s.updateSession)
  const regenerate = useCollabStore((s) => s.regenerateJoinCode)

  return (
    <div className="flex flex-col gap-3">
      <GroupLabel>{t("collaboration.session.label")}</GroupLabel>

      <div className="flex flex-col gap-1.5 rounded-lg border p-3">
        <label
          htmlFor="collab-session-name"
          className="text-xs font-medium text-foreground"
        >
          {t("collaboration.session.name.title")}
        </label>
        <Input
          id="collab-session-name"
          value={sessionName}
          maxLength={60}
          placeholder={t("collaboration.session.name.placeholder")}
          onChange={(e) => update({ sessionName: e.target.value })}
          className="h-8 text-xs"
        />
        <p className="text-[0.625rem] leading-relaxed text-muted-foreground">
          {t("collaboration.session.name.description")}
        </p>
      </div>

      <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-foreground">
            {t("collaboration.session.joinCode.title")}
          </span>
          <p className="text-[0.625rem] leading-relaxed text-muted-foreground">
            {t("collaboration.session.joinCode.description")}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="font-mono text-sm tracking-[0.2em] text-foreground tabular-nums">
            {joinCode.slice(0, 3)} {joinCode.slice(3)}
          </span>
          <Button
            variant="outline"
            size="icon-sm"
            onClick={regenerate}
            aria-label={t("collaboration.session.joinCode.regenerate")}
            title={t("collaboration.session.joinCode.regenerate")}
          >
            <RefreshCwIcon />
          </Button>
        </div>
      </div>

      <ToggleCard
        title={t("collaboration.session.discoverable.title")}
        description={t("collaboration.session.discoverable.description")}
        checked={discoverable}
        onCheckedChange={(v) => update({ discoverable: v })}
      />
      <ToggleCard
        title={t("collaboration.session.requireApproval.title")}
        description={t("collaboration.session.requireApproval.description")}
        checked={requireApproval}
        onCheckedChange={(v) => update({ requireApprovalForNewDevices: v })}
      />
    </div>
  )
}

function EditingGroup() {
  const { t } = useTranslation("settings")
  const editingMode = useCollabStore((s) => s.policy.editingMode)
  const liveEditingMode = useCollabStore((s) => s.policy.liveEditingMode)
  const setEditingMode = useCollabStore((s) => s.setEditingMode)
  const setLiveEditingMode = useCollabStore((s) => s.setLiveEditingMode)

  const editingOptions: {
    value: EditingMode
    title: string
    description: string
  }[] = [
    {
      value: "host-only",
      title: t("collaboration.editing.who.hostOnly.title"),
      description: t("collaboration.editing.who.hostOnly.description"),
    },
    {
      value: "collaborators",
      title: t("collaboration.editing.who.collaborators.title"),
      description: t("collaboration.editing.who.collaborators.description"),
    },
  ]
  const liveOptions: {
    value: LiveEditingMode
    title: string
    description: string
  }[] = [
    {
      value: "locked",
      title: t("collaboration.editing.live.locked.title"),
      description: t("collaboration.editing.live.locked.description"),
    },
    {
      value: "host-approves",
      title: t("collaboration.editing.live.hostApproves.title"),
      description: t("collaboration.editing.live.hostApproves.description"),
    },
    {
      value: "free",
      title: t("collaboration.editing.live.free.title"),
      description: t("collaboration.editing.live.free.description"),
    },
  ]

  return (
    <div className="flex flex-col gap-3">
      <GroupLabel>{t("collaboration.editing.label")}</GroupLabel>
      <span className="text-xs font-medium text-foreground">
        {t("collaboration.editing.who.label")}
      </span>
      <RadioCards
        name="collab-editing"
        label={t("collaboration.editing.who.label")}
        value={editingMode}
        options={editingOptions}
        onChange={setEditingMode}
      />
      {editingMode === "collaborators" && (
        <>
          <span className="text-xs font-medium text-foreground">
            {t("collaboration.editing.live.label")}
          </span>
          <RadioCards
            name="collab-live-editing"
            label={t("collaboration.editing.live.label")}
            value={liveEditingMode}
            options={liveOptions}
            onChange={setLiveEditingMode}
          />
        </>
      )}
    </div>
  )
}

const GoLiveRow = memo(function GoLiveRow({
  category,
}: {
  category: GoLiveCategory
}) {
  const { t } = useTranslation("settings")
  const rule = useCollabStore((s) => s.policy.goLive[category])
  const setRule = useCollabStore((s) => s.setGoLiveRule)

  return (
    <div className="flex items-center justify-between gap-4 px-3 py-2">
      <span className="text-xs text-foreground">
        {t(`collaboration.goLive.categories.${category}`)}
      </span>
      <Select
        value={rule}
        onValueChange={(v) => setRule(category, v as GoLiveRule)}
      >
        <SelectTrigger
          size="sm"
          className="w-40 text-xs"
          aria-label={t(`collaboration.goLive.categories.${category}`)}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {RULES.map((r) => (
            <SelectItem key={r} value={r} className="text-xs">
              {t(`collaboration.goLive.rules.${r}`)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
})

function GoLiveGroup() {
  const { t } = useTranslation("settings")
  const timeoutSeconds = useCollabStore((s) => s.policy.approvalTimeout.seconds)
  const onTimeout = useCollabStore((s) => s.policy.approvalTimeout.onTimeout)
  const urgentPushEnabled = useCollabStore((s) => s.policy.urgentPushEnabled)
  const setApprovalTimeout = useCollabStore((s) => s.setApprovalTimeout)
  const setUrgentPushEnabled = useCollabStore((s) => s.setUrgentPushEnabled)

  // A value persisted outside the presets (e.g. by an older build) still
  // shows up as a choice rather than an empty trigger.
  const timeoutChoices: number[] = TIMEOUT_CHOICES.includes(
    timeoutSeconds as (typeof TIMEOUT_CHOICES)[number]
  )
    ? [...TIMEOUT_CHOICES]
    : [...TIMEOUT_CHOICES, timeoutSeconds].sort((a, b) => a - b)

  return (
    <div className="flex flex-col gap-3">
      <GroupLabel>{t("collaboration.goLive.label")}</GroupLabel>
      <p className="text-[0.625rem] leading-relaxed text-muted-foreground">
        {t("collaboration.goLive.description")}
      </p>

      <div className="flex flex-col divide-y rounded-lg border">
        {collab.GO_LIVE_CATEGORIES.map((category) => (
          <GoLiveRow key={category} category={category} />
        ))}
      </div>

      <div className="flex flex-col gap-2 rounded-lg border p-3">
        <span className="text-xs font-medium text-foreground">
          {t("collaboration.goLive.timeout.title")}
        </span>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>{t("collaboration.goLive.timeout.after")}</span>
          <Select
            value={String(timeoutSeconds)}
            onValueChange={(v) => setApprovalTimeout({ seconds: Number(v) })}
          >
            <SelectTrigger
              size="sm"
              className="w-24 text-xs"
              aria-label={t("collaboration.goLive.timeout.title")}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {timeoutChoices.map((s) => (
                <SelectItem key={s} value={String(s)} className="text-xs">
                  {t("collaboration.goLive.timeout.seconds", { count: s })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={onTimeout}
            onValueChange={(v) =>
              setApprovalTimeout({ onTimeout: v as "deny" | "approve" })
            }
          >
            <SelectTrigger
              size="sm"
              className="w-36 text-xs"
              aria-label={t("collaboration.goLive.timeout.then")}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="deny" className="text-xs">
                {t("collaboration.goLive.timeout.deny")}
              </SelectItem>
              <SelectItem value="approve" className="text-xs">
                {t("collaboration.goLive.timeout.approve")}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      <ToggleCard
        title={t("collaboration.goLive.urgent.title")}
        description={t("collaboration.goLive.urgent.description")}
        checked={urgentPushEnabled}
        onCheckedChange={setUrgentPushEnabled}
      />
      <MediaLimitRow />
    </div>
  )
}

/** Largest media file a volunteer's item may copy to this machine. */
function MediaLimitRow() {
  const { t } = useTranslation("settings")
  const limit = useCollabStore((s) => s.policy.mediaSyncMaxMb)
  const setLimit = useCollabStore((s) => s.setMediaSyncMaxMb)
  const choices: number[] = (
    collab.MEDIA_SYNC_LIMITS_MB as readonly number[]
  ).includes(limit)
    ? [...collab.MEDIA_SYNC_LIMITS_MB]
    : [...collab.MEDIA_SYNC_LIMITS_MB, limit]
  const label = (mb: number) =>
    mb === 0
      ? t("collaboration.media.limit.none")
      : mb >= 1024
        ? t("collaboration.media.limit.gb", { count: mb / 1024 })
        : t("collaboration.media.limit.mb", { count: mb })
  return (
    <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-xs font-medium text-foreground">
          {t("collaboration.media.limit.title")}
        </span>
        <span className="text-[0.625rem] leading-relaxed text-muted-foreground">
          {t("collaboration.media.limit.description")}
        </span>
      </span>
      <Select value={String(limit)} onValueChange={(v) => setLimit(Number(v))}>
        <SelectTrigger
          size="sm"
          className="w-28 shrink-0 text-xs"
          aria-label={t("collaboration.media.limit.title")}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {choices.map((mb) => (
            <SelectItem key={mb} value={String(mb)} className="text-xs">
              {label(mb)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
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

const DeviceRow = memo(function DeviceRow({
  deviceId,
  activeScheduleId,
}: {
  deviceId: string
  activeScheduleId: string | null
}) {
  const { t, i18n } = useTranslation("settings")
  const device = useCollabStore((s) => collab.findDevice(s.policy, deviceId))
  const urgentPushEnabled = useCollabStore((s) => s.policy.urgentPushEnabled)
  const connected = useCollabSessionStore(
    (s) =>
      s.host?.peers.some(
        (p) => p.deviceId === deviceId && p.status === "accepted"
      ) ?? false
  )
  const excluded = useScheduleStore((s) =>
    collab.isExcludedForService(
      s.schedules.find((sc) => sc.id === activeScheduleId),
      deviceId
    )
  )
  if (!device) return null

  const store = useCollabStore.getState
  const toggleExcluded = () => {
    if (!activeScheduleId) return
    useScheduleStore
      .getState()
      .setDeviceExcludedForService(activeScheduleId, deviceId, !excluded)
  }

  return (
    <div className="flex flex-col gap-2 px-3 py-2.5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-xs font-medium text-foreground">
            {device.name || t("collaboration.devices.unnamed")}
            {device.blocked && (
              <span className="ml-2 text-[0.625rem] font-normal text-destructive">
                {t("collaboration.devices.blockedBadge")}
              </span>
            )}
            {!device.blocked && excluded && (
              <span className="ml-2 text-[0.625rem] font-normal text-muted-foreground">
                {t("collaboration.devices.removedBadge")}
              </span>
            )}
          </span>
          <span className="truncate text-[0.625rem] text-muted-foreground">
            {[
              device.userName,
              connected
                ? t("collaboration.devices.connected")
                : t("collaboration.devices.lastSeen", {
                    when: formatLastSeen(
                      device.lastSeenAt,
                      i18n.language,
                      t("collaboration.devices.never")
                    ),
                  }),
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </div>
        <Select
          value={device.role}
          onValueChange={(v) =>
            store().setDeviceRole(deviceId, v as CollabRole)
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
            {ROLES.map((role) => (
              <SelectItem key={role} value={role} className="text-xs">
                {t(`collaboration.roles.${role}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex items-center gap-2 text-[0.625rem] text-muted-foreground">
          <Switch
            checked={device.urgentPush}
            disabled={!urgentPushEnabled || device.role !== "operator"}
            onCheckedChange={(v) => store().setDeviceUrgentPush(deviceId, v)}
            aria-label={t("collaboration.devices.urgent")}
          />
          {t("collaboration.devices.urgent")}
        </label>
        <div className="flex flex-wrap gap-1.5">
          <Button
            variant="outline"
            size="xs"
            disabled={!activeScheduleId || device.blocked}
            onClick={toggleExcluded}
            title={
              activeScheduleId
                ? undefined
                : t("collaboration.devices.noActiveService")
            }
          >
            {excluded
              ? t("collaboration.devices.allowForService")
              : t("collaboration.devices.removeForService")}
          </Button>
          <Button
            variant={device.blocked ? "outline" : "destructive"}
            size="xs"
            onClick={() => store().setDeviceBlocked(deviceId, !device.blocked)}
          >
            {device.blocked
              ? t("collaboration.devices.unblock")
              : t("collaboration.devices.block")}
          </Button>
          {!device.blocked && (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => store().forgetDevice(deviceId)}
            >
              {t("collaboration.devices.forget")}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
})

function DevicesGroup() {
  const { t } = useTranslation("settings")
  // Joined into a string so the selector result is stable between renders;
  // the list only re-renders when a device is added or forgotten.
  const deviceIds = useCollabStore((s) =>
    s.policy.devices.map((d) => d.deviceId).join("\n")
  )
  const activeScheduleId = useScheduleStore((s) => s.activeScheduleId)
  const activeScheduleName = useScheduleStore(
    (s) => s.schedules.find((sc) => sc.id === s.activeScheduleId)?.name ?? null
  )
  const ids = deviceIds ? deviceIds.split("\n") : []

  return (
    <div className="flex flex-col gap-3">
      <GroupLabel>{t("collaboration.devices.label")}</GroupLabel>
      <p className="text-[0.625rem] leading-relaxed text-muted-foreground">
        {activeScheduleName
          ? t("collaboration.devices.serviceHint", { name: activeScheduleName })
          : t("collaboration.devices.noActiveService")}
      </p>
      {ids.length === 0 ? (
        <div className="rounded-lg border border-dashed p-4 text-center text-[0.625rem] text-muted-foreground">
          {t("collaboration.devices.empty")}
        </div>
      ) : (
        <div className="flex flex-col divide-y rounded-lg border">
          {ids.map((id) => (
            <DeviceRow
              key={id}
              deviceId={id}
              activeScheduleId={activeScheduleId}
            />
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * Host or join from this machine. Shown first: it's what people come here
 * for on a Sunday; the policy groups below are set up ahead of time.
 */
function ThisMachineGroup({ entitled }: { entitled: boolean }) {
  const { t } = useTranslation("settings")
  const error = useCollabSessionStore((s) => s.error)

  return (
    <div className="flex flex-col gap-3">
      <GroupLabel>{t("collaboration.thisMachine")}</GroupLabel>
      {error && (
        <div className="flex items-start justify-between gap-3 rounded-md border border-destructive/40 p-2">
          <p className="text-[0.625rem] leading-relaxed text-foreground">
            {error}
          </p>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => useCollabSessionStore.getState().clearError()}
          >
            {t("collaboration.join.dismiss")}
          </Button>
        </div>
      )}
      <HostingCard entitled={entitled} />
      <SharedFolderRow />
      <JoinCard entitled={entitled} />
      <NetworkCheck />
    </div>
  )
}

/** What volunteers put on screen: only meaningful once hosting has started. */
function ActivityGroup() {
  const { t } = useTranslation("settings")
  const hosting = useCollabSessionStore((s) => s.host !== null)
  const hasEntries = useCollabLiveStore((s) => s.activity.length > 0)
  if (!hosting && !hasEntries) return null
  return (
    <div className="flex flex-col gap-3">
      <GroupLabel>{t("collaboration.activity.label")}</GroupLabel>
      <p className="text-[0.625rem] leading-relaxed text-muted-foreground">
        {t("collaboration.activity.description")}
      </p>
      <ActivityLog />
    </div>
  )
}

export function CollaborationSection() {
  const { t } = useTranslation("settings")
  // Subscribed so the section updates when the licence changes; the rule
  // itself (incl. the dev-build fallback) lives in canUseCollaboration.
  useEntitlementsStore((s) => s.entitlement)
  useEntitlementsStore((s) => s.licenseToken)
  const entitled = canUseCollaboration()

  return (
    <div className="flex flex-col gap-6">
      <p className="text-xs leading-relaxed text-muted-foreground">
        {t("collaboration.intro")}
      </p>
      {!entitled && (
        <div className="rounded-lg border border-dashed p-3 text-[0.625rem] leading-relaxed text-muted-foreground">
          {t("collaboration.paidOnly")}
        </div>
      )}
      <ThisMachineGroup entitled={entitled} />
      <ActivityGroup />
      <SessionGroup />
      <EditingGroup />
      <GoLiveGroup />
      <DevicesGroup />
    </div>
  )
}
