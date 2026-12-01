import type { TFunction } from "i18next"

import type { EditNotice } from "@/stores/collab-edit-store"
import type { EditSummary, OpRejection } from "@/types/collab-session"

/**
 * Plain-language text for shared editing: what a collaborator's edit does
 * (for the host's approval prompt) and what became of one's own edits.
 */

/** "remove “Amazing Grace”", "add 3 items"… */
export function editSummaryText(
  summary: EditSummary,
  t: TFunction<"settings">
): string {
  const label = summary.itemLabel || t("collaboration.edits.anItem")
  switch (summary.action) {
    case "appendItem":
    case "insertItem":
    case "removeItems":
    case "updateItem":
    case "moveItem":
    case "renameSchedule":
      return t(`collaboration.edits.change.${summary.action}`, {
        label,
        count: summary.count,
      })
    default:
      return t("collaboration.edits.change.other")
  }
}

function rejectionText(
  reason: OpRejection,
  holderName: string | null | undefined,
  t: TFunction<"settings">
): string {
  if (reason === "locked") {
    return t("collaboration.lock.heldBy", {
      name: holderName || t("collaboration.edits.someone"),
    })
  }
  return t(`collaboration.edits.rejected.${reason}`)
}

export function editNoticeMessage(
  notice: EditNotice,
  t: TFunction<"settings">
): { text: string; tone: "error" | "info" | "success"; key: string } {
  switch (notice.kind) {
    case "blocked":
      return {
        text: rejectionText(notice.reason, notice.holderName, t),
        tone: "error",
        key: `blocked-${notice.reason}`,
      }
    case "rejected":
      return {
        text: t("collaboration.edits.undone", {
          reason: rejectionText(notice.reason, notice.holderName, t),
        }),
        tone: "error",
        key: `rejected-${notice.reason}`,
      }
    case "requested":
      return {
        text: t("collaboration.edits.requested"),
        tone: "info",
        key: "requested",
      }
    case "approved":
      return {
        text: t("collaboration.edits.approved"),
        tone: "success",
        key: "approved",
      }
    case "declined": {
      const reason = notice.reason
      const text =
        reason === "declined" || reason === "timed-out"
          ? t(`collaboration.edits.declined.${reason}`)
          : t("collaboration.edits.undone", {
              reason: rejectionText(reason, null, t),
            })
      return { text, tone: "error", key: `declined-${reason}` }
    }
  }
}
