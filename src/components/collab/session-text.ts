import type { TFunction } from "i18next"

import type { SessionEnd } from "@/stores/collab-session-store"

/**
 * Plain-language explanations for why a collaboration session ended or never
 * started. The network cases matter most: "can't reach the host" is nearly
 * always guest-network isolation or a firewall, so the message says so.
 */
export function sessionEndMessage(
  end: SessionEnd,
  t: TFunction<"settings">
): string {
  switch (end.kind) {
    case "refused":
      return t(`collaboration.end.refused.${end.reason}`)
    case "kicked":
      return end.reason === "blocked" ||
        end.reason === "excluded-for-service" ||
        end.reason === "host-stopped"
        ? t(`collaboration.end.kicked.${end.reason}`)
        : t("collaboration.end.kicked.other")
    case "disconnected":
      return t(`collaboration.end.disconnected.${end.reason.kind}`)
  }
}

/** First 16 hex digits of a fingerprint, grouped for reading aloud. */
export function shortFingerprint(fingerprint: string): string {
  return (fingerprint.slice(0, 16).match(/.{1,4}/g) ?? []).join(" ")
}
