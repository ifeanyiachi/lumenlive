import type { TFunction } from "i18next"

import type { LiveNotice } from "@/stores/collab-live-store"
import type { LiveSummary } from "@/types/collab-session"

/**
 * Plain-language text for going live together: what a request puts on
 * screen (approval prompts, the activity log) and what became of one's own
 * requests.
 */

/** "Scripture: John 3:16", "Blank the screen"… */
export function liveSummaryText(
  summary: LiveSummary,
  t: TFunction<"settings">
): string {
  if (summary.category === "clear") {
    return t(`collaboration.live.visibility.${summary.visibility ?? "restore"}`)
  }
  const category = t(`collaboration.goLive.categories.${summary.category}`)
  return summary.label
    ? t("collaboration.live.summary", { category, label: summary.label })
    : category
}

export function liveNoticeMessage(
  notice: LiveNotice,
  t: TFunction<"settings">
): { text: string; tone: "error" | "info" | "success"; key: string } {
  switch (notice.kind) {
    case "applied":
      return notice.urgent
        ? {
            text: t("collaboration.live.notice.appliedUrgent"),
            tone: "success",
            key: "applied",
          }
        : {
            text: t("collaboration.live.notice.applied"),
            tone: "success",
            key: "applied",
          }
    case "requested":
      return {
        text: t("collaboration.live.notice.requested"),
        tone: "info",
        key: "requested",
      }
    case "approved":
      return {
        text: t("collaboration.live.notice.approved"),
        tone: "success",
        key: "applied",
      }
    case "denied":
      return {
        text: t(`collaboration.live.notice.denied.${notice.reason}`),
        tone: "error",
        key: `denied-${notice.reason}`,
      }
    case "blocked":
      return {
        text: t(`collaboration.live.notice.blocked.${notice.reason}`),
        tone: "info",
        key: `blocked-${notice.reason}`,
      }
  }
}
