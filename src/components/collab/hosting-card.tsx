import { CopyIcon } from "lucide-react"
import { toast } from "sonner"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { useCollabSessionStore } from "@/stores/collab-session-store"
import type { PeerInfo } from "@/types/collab-session"

import { shortFingerprint } from "./session-text"

/**
 * Settings → Collaboration → "Host this machine": the on/off switch and,
 * while hosting, everything a volunteer needs to join (connect code, join
 * code lives in the Session group) plus who is connected or waiting.
 */

function copy(text: string, done: string) {
  void navigator.clipboard
    .writeText(text)
    .then(() => toast.success(done))
    .catch(() => {})
}

function PeerRow({ peer }: { peer: PeerInfo }) {
  const { t } = useTranslation("settings")
  return (
    <div className="flex items-center justify-between gap-3 px-3 py-2">
      <div className="flex min-w-0 flex-col">
        <span className="truncate text-xs text-foreground">
          {peer.deviceName}
        </span>
        <span className="truncate text-[0.625rem] text-muted-foreground">
          {[peer.userName, peer.remoteIp].filter(Boolean).join(" · ")}
        </span>
      </div>
      <span className="shrink-0 text-[0.625rem] text-muted-foreground">
        {peer.status === "accepted" && peer.role
          ? t(`collaboration.roles.${peer.role}`, { defaultValue: peer.role })
          : t(`collaboration.hosting.peerStatus.${peer.status}`)}
      </span>
    </div>
  )
}

export function HostingCard({ entitled }: { entitled: boolean }) {
  const { t } = useTranslation("settings")
  const host = useCollabSessionStore((s) => s.host)
  const busy = useCollabSessionStore((s) => s.busy)
  const joined = useCollabSessionStore(
    (s) => s.client !== null && s.client.status !== "ended"
  )

  const toggle = (on: boolean) => {
    const store = useCollabSessionStore.getState()
    void (on ? store.startHosting() : store.stopHosting())
  }

  const primary = host?.info.connectCodes[0]
  const others = host?.info.connectCodes.slice(1) ?? []

  return (
    <div className="flex flex-col gap-3 rounded-lg border p-3">
      <div className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-foreground">
            {t("collaboration.session.host.title")}
          </span>
          <p className="text-[0.625rem] leading-relaxed text-muted-foreground">
            {host
              ? t("collaboration.hosting.active", {
                  count: host.peers.filter((p) => p.status === "accepted")
                    .length,
                  port: host.info.port,
                })
              : joined
                ? t("collaboration.hosting.leaveFirst")
                : t("collaboration.hosting.description")}
          </p>
        </div>
        <Switch
          checked={host !== null}
          disabled={busy || (!host && (!entitled || joined))}
          onCheckedChange={toggle}
          aria-label={t("collaboration.session.host.title")}
        />
      </div>

      {host && (
        <>
          {primary ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-[0.625rem] font-medium tracking-wider text-muted-foreground uppercase">
                {t("collaboration.hosting.connectCode")}
              </span>
              <div className="flex items-center gap-2">
                <code className="rounded bg-muted px-2 py-1 font-mono text-xs tracking-wider text-foreground">
                  {primary.code}
                </code>
                <Button
                  variant="outline"
                  size="icon-xs"
                  onClick={() =>
                    copy(primary.code, t("collaboration.hosting.copied"))
                  }
                  aria-label={t("collaboration.hosting.copy")}
                  title={t("collaboration.hosting.copy")}
                >
                  <CopyIcon />
                </Button>
              </div>
              <p className="text-[0.625rem] leading-relaxed text-muted-foreground">
                {t("collaboration.hosting.connectCodeHint", {
                  ip: primary.ip,
                  interface: primary.interface,
                })}
              </p>
              {others.length > 0 && (
                <details className="text-[0.625rem] text-muted-foreground">
                  <summary className="cursor-pointer">
                    {t("collaboration.hosting.otherAddresses", {
                      count: others.length,
                    })}
                  </summary>
                  <ul className="mt-1 flex flex-col gap-1">
                    {others.map((c) => (
                      <li key={c.code} className="flex flex-col">
                        <span>
                          {c.interface} · {c.ip}
                          {c.likelyVirtual &&
                            ` · ${t("collaboration.hosting.virtual")}`}
                        </span>
                        <code className="font-mono">{c.code}</code>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          ) : (
            <p className="text-[0.625rem] leading-relaxed text-destructive">
              {t("collaboration.hosting.noAddress")}
            </p>
          )}

          <p className="text-[0.625rem] text-muted-foreground">
            {t("collaboration.hosting.fingerprint", {
              fingerprint: shortFingerprint(host.info.fingerprint),
            })}
          </p>

          {host.info.discoveryError && (
            <p className="text-[0.625rem] leading-relaxed text-destructive">
              {t("collaboration.hosting.discoveryFailed")}
            </p>
          )}

          {host.approvals.length > 0 && (
            <div className="flex flex-col divide-y rounded-md border border-primary/40">
              {host.approvals.map((req) => (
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
                        void useCollabSessionStore
                          .getState()
                          .approveJoin(req.connId)
                      }
                    >
                      {t("collaboration.hosting.approve")}
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() =>
                        void useCollabSessionStore
                          .getState()
                          .declineJoin(req.connId)
                      }
                    >
                      {t("collaboration.hosting.decline")}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {host.peers.length > 0 && (
            <div className="flex flex-col divide-y rounded-md border">
              {host.peers.map((peer) => (
                <PeerRow key={peer.connId} peer={peer} />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}
