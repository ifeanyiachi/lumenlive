import { useEffect, useRef } from "react"
import { toast } from "sonner"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import { useCollabSessionStore } from "@/stores/collab-session-store"

import { sessionEndMessage } from "./session-text"

/**
 * App-level collaboration UI that must work with the settings closed:
 *  - host (or co-host): a persistent toast per device waiting for approval
 *  - collaborator: a toast explaining why a session ended, and a small
 *    "Following …" pill with a Leave button while joined
 */

const approvalToastId = (connId: string) => `collab-approval-${connId}`

/**
 * The host answers its own approvals; a co-host's answers are sent to the
 * host. A machine is never both, so whichever list exists is the one to show.
 */
function ApprovalToasts() {
  const { t } = useTranslation("settings")
  const hostApprovals = useCollabSessionStore((s) => s.host?.approvals)
  const cohostApprovals = useCollabSessionStore(
    (s) => s.client?.admin?.approvals
  )
  const approvals = hostApprovals ?? cohostApprovals
  const asCohost = hostApprovals === undefined
  const shown = useRef(new Set<string>())

  useEffect(() => {
    const answer = (connId: string, approve: boolean) => {
      const store = useCollabSessionStore.getState()
      if (asCohost) {
        void store.cohostAction({
          type: approve ? "approve" : "decline",
          connId,
        })
      } else {
        void (approve ? store.approveJoin(connId) : store.declineJoin(connId))
      }
    }
    const current = new Set((approvals ?? []).map((a) => a.connId))
    for (const req of approvals ?? []) {
      if (shown.current.has(req.connId)) continue
      shown.current.add(req.connId)
      toast(
        t("collaboration.hosting.wantsToJoin", {
          name: req.userName
            ? `${req.deviceName} (${req.userName})`
            : req.deviceName,
        }),
        {
          id: approvalToastId(req.connId),
          duration: Number.POSITIVE_INFINITY,
          action: {
            label: t("collaboration.hosting.approve"),
            onClick: () => answer(req.connId, true),
          },
          cancel: {
            label: t("collaboration.hosting.decline"),
            onClick: () => answer(req.connId, false),
          },
        }
      )
    }
    // Requests answered elsewhere (settings) or abandoned: drop their toasts.
    for (const connId of shown.current) {
      if (!current.has(connId)) {
        toast.dismiss(approvalToastId(connId))
        shown.current.delete(connId)
      }
    }
  }, [approvals, asCohost, t])

  return null
}

function SessionEndToast() {
  const { t } = useTranslation("settings")
  const end = useCollabSessionStore((s) => s.client?.end ?? null)

  useEffect(() => {
    if (end) toast.error(sessionEndMessage(end, t), { duration: 10_000 })
  }, [end, t])

  return null
}

function FollowingPill() {
  const { t } = useTranslation("settings")
  const status = useCollabSessionStore((s) => s.client?.status ?? null)
  const hostName = useCollabSessionStore((s) => s.client?.hostName ?? null)

  if (status === null || status === "ended") return null
  return (
    <div className="fixed bottom-3 left-3 z-50 flex items-center gap-2 rounded-full border bg-background/95 py-1 pr-1 pl-3 text-xs shadow-md">
      <span className="size-2 rounded-full bg-primary" aria-hidden />
      <span className="text-foreground">
        {status === "joined"
          ? t("collaboration.join.following", {
              name: hostName ?? t("collaboration.join.theHost"),
            })
          : t(`collaboration.join.status.${status}`)}
      </span>
      <Button
        variant="ghost"
        size="xs"
        className="rounded-full"
        onClick={() => void useCollabSessionStore.getState().leave()}
      >
        {t("collaboration.join.leave")}
      </Button>
    </div>
  )
}

export function CollabNotifications() {
  return (
    <>
      <ApprovalToasts />
      <SessionEndToast />
      <FollowingPill />
    </>
  )
}
