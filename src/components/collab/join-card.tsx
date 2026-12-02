import { useState } from "react"
import { FolderOpenIcon, LogOutIcon, WifiIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { isValidJoinCode } from "@/lib/collab"
import { cn } from "@/lib/utils"
import { useCollabSessionStore } from "@/stores/collab-session-store"
import type { DiscoveredHost, JoinTarget } from "@/types/collab-session"

import { CohostPanel } from "./cohost-panel"
import { HostFilesDialog } from "./host-files"
import { JoinCodeInput } from "./join-code-input"
import { sessionEndMessage, shortFingerprint } from "./session-text"
import { SectionLabel, StatusDot } from "./settings-parts"

/**
 * Settings → Collaboration → join screen. Three states: the form (pick a
 * session found on the network, or type its connect code, then the join
 * code), the wait while connecting or waiting for approval, and the joined
 * screen with tabs for the role, the host's files and co-host controls.
 * Network discovery is started by the section while this screen is idle.
 */

function sameHost(a: DiscoveredHost | null, b: DiscoveredHost) {
  return a?.hostId === b.hostId
}

const leave = () => void useCollabSessionStore.getState().leave()

/** What the user has picked and typed; kept above the form so a failed
 * attempt (wrong code, host declined) returns to a filled-in form. */
interface JoinFormState {
  selected: DiscoveredHost | null
  codeMode: boolean
  connectCode: string
  joinCode: string
}

const EMPTY_FORM: JoinFormState = {
  selected: null,
  codeMode: false,
  connectCode: "",
  joinCode: "",
}

function JoinForm({
  entitled,
  form,
  setForm,
}: {
  entitled: boolean
  form: JoinFormState
  setForm: (update: Partial<JoinFormState>) => void
}) {
  const { t } = useTranslation("settings")
  const end = useCollabSessionStore((s) => s.client?.end ?? null)
  const busy = useCollabSessionStore((s) => s.busy)
  const discovered = useCollabSessionStore((s) => s.discovered)
  const { selected, codeMode, connectCode, joinCode } = form

  const target: JoinTarget | null =
    !codeMode && selected
      ? {
          kind: "discovered",
          ip: selected.addresses[0]!,
          port: selected.port,
          fingerprint: selected.fingerprint,
        }
      : codeMode && connectCode.trim()
        ? { kind: "code", code: connectCode }
        : null
  const canJoin =
    entitled && !busy && target !== null && isValidJoinCode(joinCode)
  const join = () => {
    if (!canJoin || !target) return
    void useCollabSessionStore
      .getState()
      .join(target, joinCode, (!codeMode && selected) || undefined)
  }

  return (
    <section className="flex flex-col gap-4 rounded-xl border bg-card p-4">
      <div className="flex flex-col gap-0.5">
        <span className="text-sm font-semibold text-foreground">
          {t("collaboration.join.title")}
        </span>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t("collaboration.join.description")}
        </p>
      </div>

      {end && (
        <div className="flex items-start justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2.5">
          <p className="text-xs leading-relaxed text-foreground">
            {sessionEndMessage(end, t)}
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

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <SectionLabel>
            {codeMode
              ? t("collaboration.hosting.connectCode")
              : t("collaboration.join.found")}
          </SectionLabel>
          <button
            type="button"
            className="text-xs font-medium text-primary hover:underline"
            onClick={() => setForm({ codeMode: !codeMode })}
          >
            {codeMode
              ? t("collaboration.join.useList")
              : t("collaboration.join.useCode")}
          </button>
        </div>

        {codeMode ? (
          <Input
            id="collab-connect-code"
            value={connectCode}
            placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
            aria-label={t("collaboration.join.orConnectCode")}
            onChange={(e) => setForm({ connectCode: e.target.value })}
            className="h-9 font-mono text-xs"
            spellCheck={false}
            autoComplete="off"
          />
        ) : discovered.length === 0 ? (
          <p className="rounded-lg border border-dashed px-3 py-4 text-xs text-muted-foreground">
            {t("collaboration.join.searching")}
          </p>
        ) : (
          <div
            role="radiogroup"
            aria-label={t("collaboration.join.found")}
            className="flex flex-col gap-1.5"
          >
            {discovered.map((h) => {
              const on = sameHost(selected, h)
              return (
                <button
                  key={h.hostId}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => setForm({ selected: on ? null : h })}
                  className={cn(
                    "flex items-center gap-3 rounded-lg border bg-background/60 px-3.5 py-2.5 text-left transition-colors outline-none hover:border-foreground/20 focus-visible:ring-3 focus-visible:ring-ring/50",
                    on && "border-primary bg-primary/5 hover:border-primary"
                  )}
                >
                  <span
                    className={cn(
                      "grid size-4 shrink-0 place-items-center rounded-full border-[1.5px] border-foreground/30",
                      on && "border-primary"
                    )}
                  >
                    {on && <span className="size-2 rounded-full bg-primary" />}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[0.8125rem] font-medium text-foreground">
                      {h.sessionName || t("collaboration.join.unnamedSession")}
                    </span>
                    <span className="font-mono text-[0.6875rem] text-muted-foreground">
                      {h.addresses[0]}
                    </span>
                  </span>
                  <WifiIcon className="size-4 shrink-0 text-muted-foreground" />
                </button>
              )
            })}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-2">
          <label htmlFor="collab-join-code">
            <SectionLabel>
              {t("collaboration.session.joinCode.title")}
            </SectionLabel>
          </label>
          <JoinCodeInput
            id="collab-join-code"
            value={joinCode}
            onChange={(joinCode) => setForm({ joinCode })}
            onSubmit={join}
            label={t("collaboration.session.joinCode.title")}
            invalid={end?.kind === "refused" && end.reason === "wrong-code"}
          />
        </div>
        <Button size="lg" disabled={!canJoin} onClick={join}>
          {!codeMode && selected
            ? t("collaboration.join.joinNamed", {
                name:
                  selected.sessionName ||
                  t("collaboration.join.unnamedSession"),
              })
            : t("collaboration.join.join")}
        </Button>
      </div>
    </section>
  )
}

/** Connecting, waiting for approval, or reconnecting. */
function JoinProgress() {
  const { t } = useTranslation("settings")
  const status = useCollabSessionStore((s) => s.client?.status ?? "connecting")
  return (
    <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/40 bg-primary/5 p-4">
      <div className="flex min-w-0 items-center gap-3">
        <span className="size-4 shrink-0 animate-spin rounded-full border-2 border-foreground/20 border-t-primary" />
        <span className="text-[0.8125rem] text-foreground">
          {status === "joined" || status === "ended"
            ? t("collaboration.join.status.connecting")
            : t(`collaboration.join.status.${status}`)}
        </span>
      </div>
      <Button variant="outline" size="sm" onClick={leave}>
        {t("collaboration.join.leave")}
      </Button>
    </section>
  )
}

function SharedFilesTab() {
  const { t } = useTranslation("settings")
  const [open, setOpen] = useState(false)
  return (
    <div className="flex flex-col items-start gap-3 rounded-xl border bg-card p-4">
      <p className="text-xs leading-relaxed text-muted-foreground">
        {t("collaboration.files.description")}
      </p>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <FolderOpenIcon />
        {t("collaboration.files.browse")}
      </Button>
      <HostFilesDialog open={open} onOpenChange={setOpen} />
    </div>
  )
}

function JoinedView() {
  const { t } = useTranslation("settings")
  const hostName = useCollabSessionStore(
    (s) => s.client?.hostName ?? t("collaboration.join.theHost")
  )
  const role = useCollabSessionStore((s) => s.client?.role ?? "viewer")
  const fingerprint = useCollabSessionStore(
    (s) => s.client?.fingerprint ?? null
  )
  const isCohost = useCollabSessionStore((s) => s.client?.admin != null)
  const roleName = t(`collaboration.roles.${role}`, { defaultValue: role })

  return (
    <>
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-success/40 bg-card p-4">
        <div className="flex min-w-0 items-center gap-3">
          <StatusDot live />
          <div className="flex min-w-0 flex-col">
            <span className="truncate text-sm font-semibold text-foreground">
              {t("collaboration.join.joined", {
                name: hostName,
                role: roleName,
              })}
            </span>
            <span className="text-xs text-muted-foreground">
              {[
                fingerprint &&
                  t("collaboration.hosting.fingerprintChip", {
                    fingerprint: shortFingerprint(fingerprint),
                  }),
                t("collaboration.join.outputsNote"),
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </div>
        </div>
        <Button variant="outline" size="sm" onClick={leave}>
          <LogOutIcon />
          {t("collaboration.join.leave")}
        </Button>
      </section>

      <Tabs defaultValue="role" className="gap-3">
        <TabsList variant="line">
          <TabsTrigger value="role" className="text-xs">
            {t("collaboration.joined.tabs.role")}
          </TabsTrigger>
          <TabsTrigger value="files" className="text-xs">
            {t("collaboration.joined.tabs.files")}
          </TabsTrigger>
          {isCohost && (
            <TabsTrigger value="cohost" className="text-xs">
              {t("collaboration.joined.tabs.cohost")}
            </TabsTrigger>
          )}
        </TabsList>
        <TabsContent value="role">
          <div className="flex flex-col gap-1.5 rounded-xl border bg-card p-4">
            <span className="text-sm font-semibold text-foreground">
              {t("collaboration.joined.role.title", { role: roleName })}
            </span>
            <p className="text-xs leading-relaxed text-foreground/80">
              {t(`collaboration.joined.role.${role}`, { defaultValue: "" })}
            </p>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t("collaboration.joined.role.note")}
            </p>
          </div>
        </TabsContent>
        <TabsContent value="files">
          <SharedFilesTab />
        </TabsContent>
        {isCohost && (
          <TabsContent value="cohost">
            <CohostPanel />
          </TabsContent>
        )}
      </Tabs>
    </>
  )
}

export function JoinCard({ entitled }: { entitled: boolean }) {
  const status = useCollabSessionStore((s) => s.client?.status ?? null)
  const [form, setFormState] = useState(EMPTY_FORM)
  const setForm = (update: Partial<JoinFormState>) =>
    setFormState((f) => ({ ...f, ...update }))
  if (status === null || status === "ended")
    return <JoinForm entitled={entitled} form={form} setForm={setForm} />
  if (status === "joined") return <JoinedView />
  return <JoinProgress />
}
