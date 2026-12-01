import { useState } from "react"
import { useTranslation } from "react-i18next"

import { useCollabSessionStore } from "@/stores/collab-session-store"

import { Button } from "@/components/ui/button"
import { networkCheck } from "@/services/collab-gateway"
import type { NetworkCheck as NetworkCheckResult } from "@/types/collab-session"

/**
 * "Check this network": the addresses this machine can be reached on, whether
 * Windows treats the network as Public (which blocks incoming connections by
 * default), and whether hosting is announcing. Run on demand, since reading
 * the network profile spawns a short PowerShell query.
 */
export function NetworkCheck() {
  const { t } = useTranslation("settings")
  const registry = useCollabSessionStore((s) => s.host?.registry ?? null)
  const [result, setResult] = useState<NetworkCheckResult | null>(null)
  const [running, setRunning] = useState(false)
  const [failed, setFailed] = useState(false)

  const run = async () => {
    setRunning(true)
    setFailed(false)
    try {
      setResult(await networkCheck())
    } catch {
      setFailed(true)
    } finally {
      setRunning(false)
    }
  }

  const publicProfiles =
    result?.profiles.filter((p) => p.category === "Public") ?? []
  const realAddresses = result?.addresses.filter((a) => !a.likelyVirtual) ?? []

  return (
    <div className="flex flex-col gap-2 rounded-lg border p-3">
      <div className="flex items-center justify-between gap-4">
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-foreground">
            {t("collaboration.network.title")}
          </span>
          <p className="text-[0.625rem] leading-relaxed text-muted-foreground">
            {t("collaboration.network.description")}
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={running}
          onClick={() => void run()}
        >
          {running
            ? t("collaboration.network.running")
            : t("collaboration.network.run")}
        </Button>
      </div>

      {failed && (
        <p className="text-[0.625rem] text-destructive">
          {t("collaboration.network.failed")}
        </p>
      )}

      {result && (
        <ul className="flex flex-col gap-1.5 text-[0.625rem] leading-relaxed">
          {realAddresses.length === 0 ? (
            <li className="text-destructive">
              {t("collaboration.network.noAddress")}
            </li>
          ) : (
            <li className="text-foreground">
              {t("collaboration.network.addresses", {
                list: realAddresses
                  .map((a) => `${a.ip} (${a.interface})`)
                  .join(", "),
              })}
            </li>
          )}
          {publicProfiles.map((p) => (
            <li key={p.interfaceAlias} className="text-destructive">
              {t("collaboration.network.publicProfile", {
                name: p.name || p.interfaceAlias,
              })}
            </li>
          ))}
          {result.profiles.length > 0 && publicProfiles.length === 0 && (
            <li className="text-foreground">
              {t("collaboration.network.privateProfile")}
            </li>
          )}
          {result.hostingPort !== null && (
            <li className="text-foreground">
              {result.announcing
                ? t("collaboration.network.hostingAnnounced", {
                    port: result.hostingPort,
                  })
                : t("collaboration.network.hostingHidden", {
                    port: result.hostingPort,
                  })}
            </li>
          )}
          {registry !== null && (
            <li className="text-foreground">
              {t(`collaboration.network.registry.${registry}`)}
            </li>
          )}
          <li className="text-muted-foreground">
            {t("collaboration.network.isolationTip")}
          </li>
        </ul>
      )}
    </div>
  )
}
