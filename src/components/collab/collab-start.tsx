import { ArrowRightIcon, MonitorIcon, UsersIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import { useCollabSessionStore } from "@/stores/collab-session-store"

import { StatusChip } from "./settings-parts"

/**
 * Settings → Collaboration start screen: shown while this machine is neither
 * hosting nor joined, so the first thing people decide is which side they're
 * on. Picking an option only changes the screen; nothing starts until the
 * user presses Start hosting or Join on the next one.
 */

function Choice({
  icon,
  title,
  description,
  points,
  cta,
  extra,
  onClick,
}: {
  icon: React.ReactNode
  title: string
  description: string
  points: string[]
  cta: string
  extra?: React.ReactNode
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex flex-col items-start gap-3 rounded-xl border bg-card p-5 text-left transition-colors outline-none hover:border-primary/50 hover:bg-muted/40 focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <span className="grid size-10 place-items-center rounded-xl bg-primary/10 text-primary [&_svg]:size-5">
        {icon}
      </span>
      <span className="text-base font-semibold text-foreground">{title}</span>
      <span className="text-xs leading-relaxed text-muted-foreground">
        {description}
      </span>
      <ul className="flex list-disc flex-col gap-1 pl-4 text-xs text-muted-foreground marker:text-primary">
        {points.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
      {extra}
      <span className="mt-auto inline-flex items-center gap-1.5 pt-1 text-[0.8125rem] font-medium text-primary">
        {cta}
        <ArrowRightIcon className="size-3.5 transition-transform group-hover:translate-x-0.5" />
      </span>
    </button>
  )
}

export function CollabStart({
  onChoose,
}: {
  onChoose: (choice: "host" | "join") => void
}) {
  const { t } = useTranslation("settings")
  const found = useCollabSessionStore((s) => s.discovered.length)

  return (
    <div className="flex flex-col gap-4">
      <h3 className="text-sm font-semibold text-foreground">
        {t("collaboration.start.title")}
      </h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <Choice
          icon={<MonitorIcon />}
          title={t("collaboration.start.host.title")}
          description={t("collaboration.start.host.description")}
          points={[
            t("collaboration.start.host.point1"),
            t("collaboration.start.host.point2"),
            t("collaboration.start.host.point3"),
          ]}
          cta={t("collaboration.start.host.cta")}
          onClick={() => onChoose("host")}
        />
        <Choice
          icon={<UsersIcon />}
          title={t("collaboration.start.join.title")}
          description={t("collaboration.start.join.description")}
          points={[
            t("collaboration.start.join.point1"),
            t("collaboration.start.join.point2"),
            t("collaboration.start.join.point3"),
          ]}
          cta={t("collaboration.start.join.cta")}
          extra={
            found > 0 ? (
              <StatusChip tone="positive">
                {t("collaboration.start.join.found", { count: found })}
              </StatusChip>
            ) : (
              <StatusChip>{t("collaboration.start.join.searching")}</StatusChip>
            )
          }
          onClick={() => onChoose("join")}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        {t("collaboration.start.hint")}
      </p>
    </div>
  )
}
