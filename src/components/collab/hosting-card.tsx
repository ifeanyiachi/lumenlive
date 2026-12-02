import { useState } from "react"
import {
  CopyIcon,
  LockIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  WifiIcon,
} from "lucide-react"
import { toast } from "sonner"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { formatJoinCode } from "@/lib/collab"
import { cn } from "@/lib/utils"
import { useCollabSessionStore } from "@/stores/collab-session-store"
import { useCollabStore } from "@/stores/collab-store"

import { SectionLabel, StatusChip, StatusDot } from "./settings-parts"
import { shortFingerprint } from "./session-text"

/**
 * Settings → Collaboration → host screen, top card: whether this machine is
 * hosting, the one button that starts or stops it, the session name, and —
 * while hosting — the two codes volunteers need. Who is connected lives in
 * the People tab below.
 */

function copy(text: string, done: string) {
  void navigator.clipboard
    .writeText(text)
    .then(() => toast.success(done))
    .catch(() => {})
}

function SessionNameField() {
  const { t } = useTranslation("settings")
  const sessionName = useCollabStore((s) => s.policy.sessionName)
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor="collab-session-name">
        <SectionLabel>{t("collaboration.session.name.title")}</SectionLabel>
      </label>
      <Input
        id="collab-session-name"
        value={sessionName}
        maxLength={60}
        placeholder={t("collaboration.session.name.placeholder")}
        onChange={(e) =>
          useCollabStore
            .getState()
            .updateSession({ sessionName: e.target.value })
        }
        className="h-9 text-sm font-medium"
      />
      <p className="text-xs text-muted-foreground">
        {t("collaboration.session.name.description")}
      </p>
    </div>
  )
}

function JoinCodeTile() {
  const { t } = useTranslation("settings")
  const joinCode = useCollabStore((s) => s.policy.joinCode)
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-lg border bg-background/60 p-3.5">
      <div className="flex items-center justify-between gap-2">
        <SectionLabel>{t("collaboration.session.joinCode.title")}</SectionLabel>
        <Button
          variant="ghost"
          size="icon-xs"
          onClick={() => useCollabStore.getState().regenerateJoinCode()}
          aria-label={t("collaboration.session.joinCode.regenerate")}
          title={t("collaboration.session.joinCode.regenerate")}
        >
          <RefreshCwIcon />
        </Button>
      </div>
      <span className="font-mono text-3xl leading-none tracking-[0.14em] text-foreground tabular-nums">
        {formatJoinCode(joinCode)}
      </span>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {t("collaboration.session.joinCode.description")}
      </p>
    </div>
  )
}

function ConnectCodeTile() {
  const { t } = useTranslation("settings")
  const codes = useCollabSessionStore((s) => s.host?.info.connectCodes)
  const [showOthers, setShowOthers] = useState(false)
  const primary = codes?.[0]
  const others = codes?.slice(1) ?? []

  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-lg border bg-background/60 p-3.5">
      <div className="flex items-center justify-between gap-2">
        <SectionLabel>{t("collaboration.hosting.connectCode")}</SectionLabel>
        {primary && (
          <Button
            variant="outline"
            size="xs"
            onClick={() =>
              copy(primary.code, t("collaboration.hosting.copied"))
            }
            aria-label={t("collaboration.hosting.copy")}
          >
            <CopyIcon />
            {t("collaboration.hosting.copy")}
          </Button>
        )}
      </div>
      {primary ? (
        <>
          <code className="font-mono text-xs break-all text-muted-foreground">
            {primary.code}
          </code>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t("collaboration.hosting.connectCodeHint", {
              ip: primary.ip,
              interface: primary.interface,
            })}
          </p>
          {others.length > 0 && (
            <button
              type="button"
              className="self-start text-xs font-medium text-primary hover:underline"
              onClick={() => setShowOthers((v) => !v)}
              aria-expanded={showOthers}
            >
              {showOthers
                ? t("collaboration.hosting.hideOtherAddresses")
                : t("collaboration.hosting.otherAddresses", {
                    count: others.length,
                  })}
            </button>
          )}
          {showOthers && (
            <ul className="flex flex-col gap-1.5 text-xs text-muted-foreground">
              {others.map((c) => (
                <li key={c.code} className="flex flex-col">
                  <span>
                    {c.interface} · {c.ip}
                    {c.likelyVirtual &&
                      ` · ${t("collaboration.hosting.virtual")}`}
                  </span>
                  <code className="font-mono break-all">{c.code}</code>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <p className="text-xs leading-relaxed text-destructive">
          {t("collaboration.hosting.noAddress")}
        </p>
      )}
    </div>
  )
}

function HostingChips() {
  const { t } = useTranslation("settings")
  const announced = useCollabSessionStore(
    (s) => s.host?.info.discoverable ?? false
  )
  const fingerprint = useCollabSessionStore(
    (s) => s.host?.info.fingerprint ?? ""
  )
  const requireApproval = useCollabStore(
    (s) => s.policy.requireApprovalForNewDevices
  )
  return (
    <div className="flex flex-wrap gap-1.5">
      <StatusChip tone={announced ? "positive" : "neutral"}>
        <WifiIcon />
        {announced
          ? t("collaboration.hosting.visible")
          : t("collaboration.hosting.hidden")}
      </StatusChip>
      <StatusChip>
        <ShieldCheckIcon />
        {t("collaboration.hosting.fingerprintChip", {
          fingerprint: shortFingerprint(fingerprint),
        })}
      </StatusChip>
      {requireApproval && (
        <StatusChip>
          <LockIcon />
          {t("collaboration.hosting.approvalOn")}
        </StatusChip>
      )}
    </div>
  )
}

export function HostingCard({ entitled }: { entitled: boolean }) {
  const { t } = useTranslation("settings")
  const hosting = useCollabSessionStore((s) => s.host !== null)
  const busy = useCollabSessionStore((s) => s.busy)
  const port = useCollabSessionStore((s) => s.host?.info.port ?? null)
  const connected = useCollabSessionStore(
    (s) => s.host?.peers.filter((p) => p.status === "accepted").length ?? 0
  )
  const discoveryError = useCollabSessionStore(
    (s) => s.host?.info.discoveryError ?? null
  )

  const toggle = () => {
    const store = useCollabSessionStore.getState()
    void (hosting ? store.stopHosting() : store.startHosting())
  }

  return (
    <section
      className={cn(
        "flex flex-col gap-4 rounded-xl border bg-card p-4",
        hosting && "border-success/40"
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <StatusDot live={hosting} />
          <div className="flex min-w-0 flex-col">
            <span className="text-sm font-semibold text-foreground">
              {hosting
                ? t("collaboration.hosting.statusOn")
                : t("collaboration.hosting.statusOff")}
            </span>
            <span className="text-xs text-muted-foreground">
              {hosting && port !== null
                ? t("collaboration.hosting.active", { count: connected, port })
                : t("collaboration.hosting.description")}
            </span>
          </div>
        </div>
        <Button
          variant={hosting ? "outline" : "default"}
          disabled={busy || (!hosting && !entitled)}
          onClick={toggle}
        >
          {hosting
            ? t("collaboration.hosting.stop")
            : t("collaboration.hosting.start")}
        </Button>
      </div>

      <SessionNameField />

      {hosting ? (
        <>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <JoinCodeTile />
            <ConnectCodeTile />
          </div>
          <HostingChips />
          {discoveryError && (
            <p className="text-xs leading-relaxed text-destructive">
              {t("collaboration.hosting.discoveryFailed")}
            </p>
          )}
        </>
      ) : (
        <p className="text-xs text-muted-foreground">
          {t("collaboration.hosting.codesLater")}
        </p>
      )}
    </section>
  )
}
