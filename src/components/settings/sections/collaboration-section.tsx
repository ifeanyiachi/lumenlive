import { memo, useEffect, useState } from "react"
import { ArrowLeftIcon, LockIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import * as collab from "@/lib/collab"
import { useCollabLiveStore } from "@/stores/collab-live-store"
import { useCollabStore } from "@/stores/collab-store"
import {
  canUseCollaboration,
  useCollabSessionStore,
} from "@/stores/collab-session-store"
import { useEntitlementsStore } from "@/stores/entitlements-store"
import type {
  EditingMode,
  GoLiveCategory,
  GoLiveRule,
  LiveEditingMode,
} from "@/types/collab"

import { ActivityLog } from "@/components/collab/activity-log"
import { CollabStart } from "@/components/collab/collab-start"
import { HostingCard } from "@/components/collab/hosting-card"
import { DevicesList, JoinRequests } from "@/components/collab/host-people"
import { JoinCard } from "@/components/collab/join-card"
import { NetworkCheck } from "@/components/collab/network-check"
import {
  SectionLabel,
  SettingRow,
  SettingsGroup,
} from "@/components/collab/settings-parts"
import { SharedFolderRow } from "@/components/collab/shared-folder-row"

import { SegmentedControl } from "../ui/segmented-control"

/**
 * Settings → Collaboration. Opens on a start screen that asks whether this
 * machine hosts or joins; hosting or an active joined session skips it (see
 * `collabView`). The host screen is a session card plus tabs for People,
 * Permissions, Access & network and Activity; the join screen is the join
 * form, then the joined session. Each group is its own leaf so a change to
 * one control doesn't re-render the rest.
 */

const RULES: readonly GoLiveRule[] = ["allowed", "approval", "blocked"]
const RULE_TONE = {
  allowed: "positive",
  approval: "warning",
  blocked: "danger",
} as const
const TIMEOUT_CHOICES = [5, 10, 15, 30, 60, 120] as const

// ---------------------------------------------------------------------------
// Host → Permissions
// ---------------------------------------------------------------------------

function EditingGroup() {
  const { t } = useTranslation("settings")
  const editingMode = useCollabStore((s) => s.policy.editingMode)
  const liveEditingMode = useCollabStore((s) => s.policy.liveEditingMode)

  const liveKey = {
    locked: "locked",
    "host-approves": "hostApproves",
    free: "free",
  } as const

  return (
    <div className="flex flex-col gap-2">
      <SectionLabel>{t("collaboration.editing.label")}</SectionLabel>
      <SettingsGroup>
        <SettingRow
          title={t("collaboration.editing.who.label")}
          description={
            editingMode === "host-only"
              ? t("collaboration.editing.who.hostOnly.description")
              : t("collaboration.editing.who.collaborators.description")
          }
        >
          <SegmentedControl<EditingMode>
            label={t("collaboration.editing.who.label")}
            value={editingMode}
            onChange={(v) => useCollabStore.getState().setEditingMode(v)}
            options={[
              {
                value: "host-only",
                label: t("collaboration.editing.who.hostOnly.title"),
              },
              {
                value: "collaborators",
                label: t("collaboration.editing.who.collaborators.title"),
              },
            ]}
          />
        </SettingRow>
        {editingMode === "collaborators" && (
          <SettingRow
            title={t("collaboration.editing.live.label")}
            description={t(
              `collaboration.editing.live.${liveKey[liveEditingMode]}.description`
            )}
          >
            <SegmentedControl<LiveEditingMode>
              label={t("collaboration.editing.live.label")}
              value={liveEditingMode}
              onChange={(v) => useCollabStore.getState().setLiveEditingMode(v)}
              options={(["locked", "host-approves", "free"] as const).map(
                (mode) => ({
                  value: mode,
                  label: t(`collaboration.editing.liveShort.${liveKey[mode]}`),
                })
              )}
            />
          </SettingRow>
        )}
      </SettingsGroup>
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
  const label = t(`collaboration.goLive.categories.${category}`)

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 px-4 py-2">
      <span className="text-[0.8125rem] text-foreground">{label}</span>
      <SegmentedControl<GoLiveRule>
        label={label}
        value={rule}
        onChange={(v) => useCollabStore.getState().setGoLiveRule(category, v)}
        options={RULES.map((r) => ({
          value: r,
          label: t(`collaboration.goLive.short.${r}`),
          tone: RULE_TONE[r],
        }))}
      />
    </div>
  )
})

function GoLiveGroup() {
  const { t } = useTranslation("settings")
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5">
        <SectionLabel>{t("collaboration.goLive.operatorsLabel")}</SectionLabel>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t("collaboration.goLive.description")}
        </p>
      </div>
      <SettingsGroup>
        {collab.GO_LIVE_CATEGORIES.map((category) => (
          <GoLiveRow key={category} category={category} />
        ))}
      </SettingsGroup>
    </div>
  )
}

function RequestsGroup() {
  const { t } = useTranslation("settings")
  const timeoutSeconds = useCollabStore((s) => s.policy.approvalTimeout.seconds)
  const onTimeout = useCollabStore((s) => s.policy.approvalTimeout.onTimeout)
  const urgentPushEnabled = useCollabStore((s) => s.policy.urgentPushEnabled)
  const store = useCollabStore.getState

  // A value persisted outside the presets (e.g. by an older build) still
  // shows up as a choice rather than an empty trigger.
  const timeoutChoices: number[] = TIMEOUT_CHOICES.includes(
    timeoutSeconds as (typeof TIMEOUT_CHOICES)[number]
  )
    ? [...TIMEOUT_CHOICES]
    : [...TIMEOUT_CHOICES, timeoutSeconds].sort((a, b) => a - b)

  return (
    <div className="flex flex-col gap-2">
      <SectionLabel>{t("collaboration.goLive.requestsLabel")}</SectionLabel>
      <SettingsGroup>
        <SettingRow title={t("collaboration.goLive.timeout.title")}>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>{t("collaboration.goLive.timeout.after")}</span>
            <Select
              value={String(timeoutSeconds)}
              onValueChange={(v) =>
                store().setApprovalTimeout({ seconds: Number(v) })
              }
            >
              <SelectTrigger
                size="sm"
                className="w-28 text-xs"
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
                store().setApprovalTimeout({
                  onTimeout: v as "deny" | "approve",
                })
              }
            >
              <SelectTrigger
                size="sm"
                className="w-32 text-xs"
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
        </SettingRow>
        <SettingRow
          title={t("collaboration.goLive.urgent.title")}
          description={t("collaboration.goLive.urgent.description")}
        >
          <Switch
            checked={urgentPushEnabled}
            onCheckedChange={(v) => store().setUrgentPushEnabled(v)}
            aria-label={t("collaboration.goLive.urgent.title")}
          />
        </SettingRow>
        <MediaLimitRow />
      </SettingsGroup>
    </div>
  )
}

/** Largest media file a volunteer's item may copy to this machine. */
function MediaLimitRow() {
  const { t } = useTranslation("settings")
  const limit = useCollabStore((s) => s.policy.mediaSyncMaxMb)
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
    <SettingRow
      title={t("collaboration.media.limit.title")}
      description={t("collaboration.media.limit.description")}
    >
      <Select
        value={String(limit)}
        onValueChange={(v) =>
          useCollabStore.getState().setMediaSyncMaxMb(Number(v))
        }
      >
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
    </SettingRow>
  )
}

// ---------------------------------------------------------------------------
// Host → Access & network
// ---------------------------------------------------------------------------

function AccessGroup() {
  const { t } = useTranslation("settings")
  const discoverable = useCollabStore((s) => s.policy.discoverable)
  const requireApproval = useCollabStore(
    (s) => s.policy.requireApprovalForNewDevices
  )
  return (
    <SettingsGroup>
      <SettingRow
        title={t("collaboration.session.discoverable.title")}
        description={t("collaboration.session.discoverable.description")}
      >
        <Switch
          checked={discoverable}
          onCheckedChange={(v) =>
            useCollabStore.getState().updateSession({ discoverable: v })
          }
          aria-label={t("collaboration.session.discoverable.title")}
        />
      </SettingRow>
      <SettingRow
        title={t("collaboration.session.requireApproval.title")}
        description={t("collaboration.session.requireApproval.description")}
      >
        <Switch
          checked={requireApproval}
          onCheckedChange={(v) =>
            useCollabStore
              .getState()
              .updateSession({ requireApprovalForNewDevices: v })
          }
          aria-label={t("collaboration.session.requireApproval.title")}
        />
      </SettingRow>
    </SettingsGroup>
  )
}

// ---------------------------------------------------------------------------
// Screens
// ---------------------------------------------------------------------------

function TabCount({ count, urgent }: { count: number; urgent?: boolean }) {
  if (count === 0) return null
  return (
    <span
      className={
        urgent
          ? "rounded-full bg-warning px-1.5 font-mono text-[0.625rem] leading-4 text-warning-foreground"
          : "rounded-full bg-muted px-1.5 font-mono text-[0.625rem] leading-4 text-muted-foreground"
      }
    >
      {count}
    </span>
  )
}

function HostTabs() {
  const { t } = useTranslation("settings")
  const requests = useCollabSessionStore((s) => s.host?.approvals.length ?? 0)
  const devices = useCollabStore((s) => s.policy.devices.length)
  const activity = useCollabLiveStore((s) => s.activity.length)
  const [tab, setTab] = useState("people")

  return (
    <Tabs value={tab} onValueChange={setTab} className="gap-3">
      <TabsList variant="line" className="max-w-full overflow-x-auto">
        <TabsTrigger value="people" className="text-xs">
          {t("collaboration.tabs.people")}
          {requests > 0 ? (
            <span aria-label={t("collaboration.tabs.requests")}>
              <TabCount count={requests} urgent />
            </span>
          ) : (
            <TabCount count={devices} />
          )}
        </TabsTrigger>
        <TabsTrigger value="permissions" className="text-xs">
          {t("collaboration.tabs.permissions")}
        </TabsTrigger>
        <TabsTrigger value="access" className="text-xs">
          {t("collaboration.tabs.access")}
        </TabsTrigger>
        <TabsTrigger value="activity" className="text-xs">
          {t("collaboration.tabs.activity")}
          <TabCount count={activity} />
        </TabsTrigger>
      </TabsList>

      <TabsContent value="people" className="flex flex-col gap-3">
        <JoinRequests />
        <DevicesList />
      </TabsContent>
      <TabsContent value="permissions" className="flex flex-col gap-5">
        <EditingGroup />
        <GoLiveGroup />
        <RequestsGroup />
      </TabsContent>
      <TabsContent value="access" className="flex flex-col gap-3">
        <AccessGroup />
        <SharedFolderRow />
        <NetworkCheck />
      </TabsContent>
      <TabsContent value="activity" className="flex flex-col gap-2">
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t("collaboration.activity.description")}
        </p>
        <ActivityLog />
      </TabsContent>
    </Tabs>
  )
}

/**
 * Back to the start screen while idle; while hosting or joined, says why
 * there's no way back instead of hiding it.
 */
function ModeBar({
  view,
  live,
  onBack,
}: {
  view: "host" | "join"
  live: boolean
  onBack: () => void
}) {
  const { t } = useTranslation("settings")
  if (live) {
    return (
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <LockIcon className="size-3" />
        {view === "host"
          ? t("collaboration.start.lockedHosting")
          : t("collaboration.start.lockedJoined")}
      </p>
    )
  }
  return (
    <Button
      variant="ghost"
      size="sm"
      className="-ml-2 self-start text-muted-foreground"
      onClick={onBack}
    >
      <ArrowLeftIcon />
      {t("collaboration.start.back")}
    </Button>
  )
}

function SessionError() {
  const { t } = useTranslation("settings")
  const error = useCollabSessionStore((s) => s.error)
  if (!error) return null
  return (
    <div className="flex items-start justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2.5">
      <p className="text-xs leading-relaxed text-foreground">{error}</p>
      <Button
        variant="ghost"
        size="xs"
        onClick={() => useCollabSessionStore.getState().clearError()}
      >
        {t("collaboration.join.dismiss")}
      </Button>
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

  const hosting = useCollabSessionStore((s) => s.host !== null)
  const clientActive = useCollabSessionStore(
    (s) => s.client !== null && s.client.status !== "ended"
  )
  const [choice, setChoice] = useState<"host" | "join" | null>(null)
  const view = collab.collabView({ hosting, clientActive, choice })
  // Follow live state into the pick, so stopping hosting (or being dropped
  // from a session) stays on that screen instead of jumping to the start.
  if (view !== "start" && view !== choice) setChoice(view)

  // Look for sessions while the start or join screen is up and idle; the
  // start screen shows how many it found.
  const discovering = view !== "host" && !clientActive
  useEffect(() => {
    if (!discovering) return
    void useCollabSessionStore.getState().startDiscovery()
    return () => void useCollabSessionStore.getState().stopDiscovery()
  }, [discovering])

  return (
    <div className="flex flex-col gap-5">
      {view === "start" ? (
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t("collaboration.intro")}
        </p>
      ) : (
        <ModeBar
          view={view}
          live={view === "host" ? hosting : clientActive}
          onBack={() => setChoice(null)}
        />
      )}
      {!entitled && (
        <div className="rounded-lg border border-dashed p-3 text-xs leading-relaxed text-muted-foreground">
          {t("collaboration.paidOnly")}
        </div>
      )}
      <SessionError />

      {view === "start" && <CollabStart onChoose={setChoice} />}
      {view === "host" && (
        <>
          <HostingCard entitled={entitled} />
          <HostTabs />
        </>
      )}
      {view === "join" && <JoinCard entitled={entitled} />}
    </div>
  )
}
