import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { isValidJoinCode } from "@/lib/collab"
import { cn } from "@/lib/utils"
import { useCollabSessionStore } from "@/stores/collab-session-store"
import type { DiscoveredHost, JoinTarget } from "@/types/collab-session"

import { CohostPanel } from "./cohost-panel"
import { sessionEndMessage, shortFingerprint } from "./session-text"

/**
 * Settings → Collaboration → "Join a session": pick a host found on the
 * network or type its connect code, enter the join code, and follow the
 * outcome. Discovery runs while this card is on screen and this machine
 * isn't hosting.
 */

function sameHost(a: DiscoveredHost | null, b: DiscoveredHost) {
  return a?.hostId === b.hostId
}

export function JoinCard({ entitled }: { entitled: boolean }) {
  const { t } = useTranslation("settings")
  const client = useCollabSessionStore((s) => s.client)
  const busy = useCollabSessionStore((s) => s.busy)
  const hosting = useCollabSessionStore((s) => s.host !== null)
  const discovered = useCollabSessionStore((s) => s.discovered)

  const [selected, setSelected] = useState<DiscoveredHost | null>(null)
  const [connectCode, setConnectCode] = useState("")
  const [joinCode, setJoinCode] = useState("")

  const active = client !== null && client.status !== "ended"

  useEffect(() => {
    if (hosting || active) return
    const store = useCollabSessionStore.getState()
    void store.startDiscovery()
    return () => void useCollabSessionStore.getState().stopDiscovery()
  }, [hosting, active])

  if (hosting) return null

  if (active) {
    return (
      <div className="flex flex-col gap-3 rounded-lg border p-3">
        <div className="flex items-center justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-xs font-medium text-foreground">
              {client.status === "joined"
                ? t("collaboration.join.joined", {
                    name: client.hostName ?? t("collaboration.join.theHost"),
                    role: t(`collaboration.roles.${client.role ?? "viewer"}`, {
                      defaultValue: client.role ?? "",
                    }),
                  })
                : t(`collaboration.join.status.${client.status}`)}
            </span>
            {client.fingerprint && (
              <span className="text-[0.625rem] text-muted-foreground">
                {t("collaboration.hosting.fingerprint", {
                  fingerprint: shortFingerprint(client.fingerprint),
                })}
              </span>
            )}
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void useCollabSessionStore.getState().leave()}
          >
            {t("collaboration.join.leave")}
          </Button>
        </div>
        <CohostPanel />
      </div>
    )
  }

  const target: JoinTarget | null = selected
    ? {
        kind: "discovered",
        ip: selected.addresses[0]!,
        port: selected.port,
        fingerprint: selected.fingerprint,
      }
    : connectCode.trim()
      ? { kind: "code", code: connectCode }
      : null
  const canJoin =
    entitled && !busy && target !== null && isValidJoinCode(joinCode.trim())

  return (
    <div className="flex flex-col gap-3 rounded-lg border p-3">
      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium text-foreground">
          {t("collaboration.join.title")}
        </span>
        <p className="text-[0.625rem] leading-relaxed text-muted-foreground">
          {t("collaboration.join.description")}
        </p>
      </div>

      {client?.end && (
        <div className="flex items-start justify-between gap-3 rounded-md border border-destructive/40 p-2">
          <p className="text-[0.625rem] leading-relaxed text-foreground">
            {sessionEndMessage(client.end, t)}
          </p>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => useCollabSessionStore.getState().dismissClient()}
          >
            {t("collaboration.join.dismiss")}
          </Button>
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        <span className="text-[0.625rem] font-medium tracking-wider text-muted-foreground uppercase">
          {t("collaboration.join.found")}
        </span>
        {discovered.length === 0 ? (
          <p className="text-[0.625rem] text-muted-foreground">
            {t("collaboration.join.searching")}
          </p>
        ) : (
          <div className="flex flex-col gap-1">
            {discovered.map((h) => (
              <button
                key={h.hostId}
                type="button"
                onClick={() => {
                  setSelected(sameHost(selected, h) ? null : h)
                  setConnectCode("")
                }}
                className={cn(
                  "flex items-center justify-between rounded-md border px-3 py-2 text-left text-xs transition-colors hover:bg-muted/60",
                  sameHost(selected, h) && "border-primary bg-primary/5"
                )}
              >
                <span className="truncate text-foreground">
                  {h.sessionName || t("collaboration.join.unnamedSession")}
                </span>
                <span className="shrink-0 text-[0.625rem] text-muted-foreground">
                  {h.addresses[0]}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        <label
          htmlFor="collab-connect-code"
          className="text-[0.625rem] font-medium tracking-wider text-muted-foreground uppercase"
        >
          {t("collaboration.join.orConnectCode")}
        </label>
        <Input
          id="collab-connect-code"
          value={connectCode}
          placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
          onChange={(e) => {
            setConnectCode(e.target.value)
            if (e.target.value) setSelected(null)
          }}
          className="h-8 font-mono text-xs"
          spellCheck={false}
          autoComplete="off"
        />
      </div>

      <div className="flex items-end gap-2">
        <div className="flex flex-1 flex-col gap-1.5">
          <label
            htmlFor="collab-join-code"
            className="text-[0.625rem] font-medium tracking-wider text-muted-foreground uppercase"
          >
            {t("collaboration.session.joinCode.title")}
          </label>
          <Input
            id="collab-join-code"
            value={joinCode}
            inputMode="numeric"
            maxLength={7}
            placeholder="000000"
            onChange={(e) => setJoinCode(e.target.value.replace(/\D/g, ""))}
            className="h-8 font-mono text-xs tracking-[0.2em]"
            autoComplete="off"
          />
        </div>
        <Button
          size="sm"
          disabled={!canJoin}
          onClick={() =>
            target &&
            void useCollabSessionStore
              .getState()
              .join(target, joinCode, selected ?? undefined)
          }
        >
          {t("collaboration.join.join")}
        </Button>
      </div>
    </div>
  )
}
