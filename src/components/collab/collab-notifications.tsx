import { useEffect, useRef } from "react"
import { toast } from "sonner"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import { useCollabEditStore } from "@/stores/collab-edit-store"
import { useCollabLiveStore } from "@/stores/collab-live-store"
import { useCollabMediaStore } from "@/stores/collab-media-store"
import { useCollabFilesStore } from "@/stores/collab-files-store"
import { answerUpload } from "@/stores/collab/host-folder"
import { formatBytes } from "@/lib/i18n/format"
import { syncPercent } from "@/lib/collab/media"
import { useCollabSessionStore } from "@/stores/collab-session-store"

import { editNoticeMessage, editSummaryText } from "./edit-text"
import { liveNoticeMessage, liveSummaryText } from "./live-text"
import { sessionEndMessage } from "./session-text"

/**
 * App-level collaboration UI that must work with the settings closed:
 *  - host (or co-host): a persistent toast per device waiting for approval,
 *    and a counting-down toast per edit or go-live request waiting for
 *    approval; the host also hears about urgent pushes (with Undo) and has a
 *    small "Hosting" pill with "Undo push" for the last collaborator push
 *  - collaborator: toasts about its own edits and go-live requests, a toast
 *    explaining why a session ended, and a small pill with a Leave button
 *
 * Toasts never block anything: the host's own controls stay usable while
 * requests wait.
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

const editToastId = (requestId: string) => `collab-edit-request-${requestId}`

/**
 * Edits collaborators made while the service is live under "I approve each
 * change". The host answers its own; a co-host's answers go to the host.
 * Each toast lasts until the request times out (the host then applies the
 * policy's timeout rule).
 */
function EditRequestToasts() {
  const { t } = useTranslation("settings")
  const hostRequests = useCollabEditStore((s) =>
    s.selfId === "host" ? s.editRequests : undefined
  )
  const cohostRequests = useCollabSessionStore(
    (s) => s.client?.admin?.editRequests
  )
  const requests = hostRequests ?? cohostRequests
  const shown = useRef(new Set<string>())

  useEffect(() => {
    const answer = (requestId: string, approve: boolean) =>
      useCollabEditStore.getState().answerEditRequest(requestId, approve)
    const current = new Set((requests ?? []).map((r) => r.requestId))
    for (const req of requests ?? []) {
      if (shown.current.has(req.requestId)) continue
      shown.current.add(req.requestId)
      toast(
        t("collaboration.edits.request", {
          name: req.name,
          change: editSummaryText(req.summary, t),
        }),
        {
          id: editToastId(req.requestId),
          duration: Math.max(1000, req.expiresAt - Date.now()),
          action: {
            label: t("collaboration.hosting.approve"),
            onClick: () => answer(req.requestId, true),
          },
          cancel: {
            label: t("collaboration.hosting.decline"),
            onClick: () => answer(req.requestId, false),
          },
        }
      )
    }
    for (const id of shown.current) {
      if (!current.has(id)) {
        toast.dismiss(editToastId(id))
        shown.current.delete(id)
      }
    }
  }, [requests, t])

  return null
}

/** What became of this collaborator's own edits. */
function EditNoticeToasts() {
  const { t } = useTranslation("settings")
  const notice = useCollabEditStore((s) => s.notice)

  useEffect(() => {
    if (!notice) return
    const { text, tone, key } = editNoticeMessage(notice, t)
    // One toast per kind of message: a burst of refused keystrokes shows once.
    const opts = { id: `collab-edit-${key}` }
    if (tone === "error") toast.error(text, opts)
    else if (tone === "success") toast.success(text, opts)
    else toast.info(text, opts)
  }, [notice, t])

  return null
}

const liveToastId = (requestId: string) => `collab-live-request-${requestId}`

/**
 * Go-live requests ("Needs approval" content). Like edit requests: the host
 * answers its own, a co-host's answer goes to the host, and each toast lasts
 * until the request times out.
 */
function LiveRequestToasts() {
  const { t } = useTranslation("settings")
  const isHost = useCollabSessionStore((s) => s.host !== null)
  const hostRequests = useCollabLiveStore((s) =>
    isHost ? s.liveRequests : undefined
  )
  const cohostRequests = useCollabSessionStore(
    (s) => s.client?.admin?.liveRequests
  )
  const requests = hostRequests ?? cohostRequests
  const shown = useRef(new Set<string>())

  useEffect(() => {
    const answer = (requestId: string, approve: boolean) =>
      useCollabLiveStore.getState().answerLiveRequest(requestId, approve)
    const current = new Set((requests ?? []).map((r) => r.requestId))
    for (const req of requests ?? []) {
      if (shown.current.has(req.requestId)) continue
      shown.current.add(req.requestId)
      toast(
        t("collaboration.live.request", {
          name: req.name,
          what: liveSummaryText(req.summary, t),
        }),
        {
          id: liveToastId(req.requestId),
          duration: Math.max(1000, req.expiresAt - Date.now()),
          action: {
            label: t("collaboration.hosting.approve"),
            onClick: () => answer(req.requestId, true),
          },
          cancel: {
            label: t("collaboration.hosting.decline"),
            onClick: () => answer(req.requestId, false),
          },
        }
      )
    }
    for (const id of shown.current) {
      if (!current.has(id)) {
        toast.dismiss(liveToastId(id))
        shown.current.delete(id)
      }
    }
  }, [requests, t])

  return null
}

/** Host: an urgent push went on screen without waiting; offer to undo it. */
function PushNoticeToast() {
  const { t } = useTranslation("settings")
  const notice = useCollabLiveStore((s) => s.pushNotice)

  useEffect(() => {
    if (!notice) return
    toast.warning(
      t("collaboration.live.urgentPushed", {
        name: notice.name,
        what: liveSummaryText(notice.summary, t),
      }),
      {
        id: "collab-urgent-push",
        duration: 15_000,
        action: {
          label: t("collaboration.live.undo"),
          onClick: () => {
            // Only if it's still the push that can be undone.
            const { lastPush, undoLastPush } = useCollabLiveStore.getState()
            if (lastPush?.entryId === notice.entryId) undoLastPush()
          },
        },
      }
    )
  }, [notice, t])

  return null
}

/** Collaborator: what became of its go-live requests. */
function LiveNoticeToasts() {
  const { t } = useTranslation("settings")
  const notice = useCollabLiveStore((s) => s.notice)
  const waiting = useCollabLiveStore((s) => s.waiting !== null)

  useEffect(() => {
    if (!notice) return
    const { text, tone, key } = liveNoticeMessage(notice, t)
    if (notice.kind === "requested") {
      // Stays until the host answers (see below).
      toast.loading(text, { id: "collab-live-waiting" })
      return
    }
    const opts = { id: `collab-live-${key}` }
    if (tone === "error") toast.error(text, opts)
    else if (tone === "success") toast.success(text, opts)
    else toast.info(text, opts)
  }, [notice, t])

  useEffect(() => {
    if (!waiting) toast.dismiss("collab-live-waiting")
  }, [waiting])

  return null
}

/** Host: a small reminder that this machine is hosting, with "Undo push". */
function HostingPill() {
  const { t } = useTranslation("settings")
  const connected = useCollabSessionStore(
    (s) => s.host?.peers.filter((p) => p.status === "accepted").length ?? null
  )
  const lastPushName = useCollabLiveStore((s) => s.lastPush?.name ?? null)

  if (connected === null) return null
  return (
    <div className="fixed bottom-3 left-3 z-50 flex items-center gap-2 rounded-full border bg-background/95 py-1 pr-1 pl-3 text-xs shadow-md">
      <span className="size-2 rounded-full bg-success" aria-hidden />
      <span className="text-foreground">
        {t("collaboration.live.hosting", { count: connected })}
      </span>
      {lastPushName ? (
        <Button
          variant="ghost"
          size="xs"
          className="rounded-full"
          onClick={() => useCollabLiveStore.getState().undoLastPush()}
        >
          {t("collaboration.live.undoPush", { name: lastPushName })}
        </Button>
      ) : (
        <span className="pr-2" />
      )}
    </div>
  )
}

/** Host: a media item was kept off air because its file is still copying. */
function MediaBlockedToast() {
  const { t } = useTranslation("settings")
  const blocked = useCollabMediaStore((s) => s.blocked)

  useEffect(() => {
    if (!blocked) return
    const { status } = blocked
    toast.warning(
      status.state === "syncing" || status.state === "waiting"
        ? t("collaboration.media.blockedSyncing", {
            name: blocked.label,
            percent: syncPercent(status),
          })
        : t("collaboration.media.blockedMissing", { name: blocked.label }),
      { id: "collab-media-blocked" }
    )
  }, [blocked, t])

  return null
}

const uploadToastId = (id: string) => `collab-upload-${id}`

/** Host: a collaborator offers a file for the shared folder. */
function UploadRequestToasts() {
  const { t } = useTranslation("settings")
  const uploads = useCollabFilesStore((s) => s.pendingUploads)
  const shown = useRef(new Set<string>())

  useEffect(() => {
    const current = new Set(uploads.map((u) => u.uploadId))
    for (const u of uploads) {
      if (shown.current.has(u.uploadId)) continue
      shown.current.add(u.uploadId)
      toast(
        t("collaboration.files.offer", {
          name: u.fromName,
          file: u.name,
          size: formatBytes(u.size),
        }),
        {
          id: uploadToastId(u.uploadId),
          duration: Number.POSITIVE_INFINITY,
          action: {
            label: t("collaboration.files.accept"),
            onClick: () => answerUpload(u.uploadId, true),
          },
          cancel: {
            label: t("collaboration.hosting.decline"),
            onClick: () => answerUpload(u.uploadId, false),
          },
        }
      )
    }
    for (const id of shown.current) {
      if (!current.has(id)) {
        toast.dismiss(uploadToastId(id))
        shown.current.delete(id)
      }
    }
  }, [uploads, t])

  return null
}

/** Collaborator: what became of a file it sent to the host. */
function UploadNoticeToasts() {
  const { t } = useTranslation("settings")
  const notice = useCollabFilesStore((s) => s.uploadNotice)

  useEffect(() => {
    if (!notice) return
    const opts = { id: `collab-upload-notice-${notice.kind}` }
    if (notice.kind === "sent") {
      toast.info(t("collaboration.files.sent", { file: notice.name }), opts)
    } else if (notice.kind === "done") {
      toast.success(t("collaboration.files.done", { file: notice.name }), opts)
    } else {
      toast.error(
        t(`collaboration.files.declined.${notice.reason}`, {
          file: notice.name,
        }),
        opts
      )
    }
  }, [notice, t])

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

/** Collaborator: which outputs were switched off so the host can drive them. */
function OutputsTurnedOffToast() {
  const { t } = useTranslation("settings")
  const names = useCollabSessionStore((s) => s.outputsTurnedOff)

  useEffect(() => {
    if (names.length === 0) return
    toast.info(
      t("collaboration.join.outputsTurnedOff", { names: names.join(", ") }),
      { id: "collab-outputs-off", duration: 8000 }
    )
    useCollabSessionStore.getState().clearOutputsTurnedOff()
  }, [names, t])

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
      <EditRequestToasts />
      <EditNoticeToasts />
      <LiveRequestToasts />
      <PushNoticeToast />
      <LiveNoticeToasts />
      <MediaBlockedToast />
      <UploadRequestToasts />
      <UploadNoticeToasts />
      <SessionEndToast />
      <OutputsTurnedOffToast />
      <FollowingPill />
      <HostingPill />
    </>
  )
}
