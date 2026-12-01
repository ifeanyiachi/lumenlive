import type { AlertTemplate } from "@/types/alert"
import type { ScheduleItem } from "@/types/schedule"

import type { BroadcastState } from "./broadcast/types"

/**
 * While this machine follows a collaboration host, the host owns the audience
 * output: taking something live, blanking or clearing the screen, turning the
 * output on/off and showing an alert become *requests to the host* instead of
 * local actions. The collaboration session registers an intercept here; the
 * broadcast and alert stores consult it at those few choke points. Each
 * handler returns true when it took the action over (the store then does
 * nothing locally).
 *
 * Kept in its own module so the broadcast store doesn't import the
 * collaboration stores (which import it).
 */
export interface LiveIntercept {
  /** The operator pressed Take / Go Live with this preview staged. */
  take: (state: BroadcastState) => boolean
  /** Blank or clear toggled; the value is what it would become. */
  visibility: (change: { blackout?: boolean; clear?: boolean }) => boolean
  /** The output's on-air switch. */
  setOnAir: (on: boolean) => boolean
  alert: (template: AlertTemplate, message: string) => boolean
}

let intercept: LiveIntercept | null = null

/** Register the intercept; the disposer removes it if it's still current. */
export function setLiveIntercept(next: LiveIntercept): () => void {
  intercept = next
  return () => {
    if (intercept === next) intercept = null
  }
}

export function liveIntercept(): LiveIntercept | null {
  return intercept
}

/**
 * Whether an item may go live: the collaboration host refuses a media item
 * whose file is still copying from a collaborator (media sync). Returns a
 * reason, or null when it may.
 */
export type MediaGate = (item: ScheduleItem) => string | null

let mediaGate: MediaGate | null = null

export function setMediaGate(next: MediaGate): () => void {
  mediaGate = next
  return () => {
    if (mediaGate === next) mediaGate = null
  }
}

export function mediaBlocked(item: ScheduleItem): string | null {
  return mediaGate ? mediaGate(item) : null
}
