import * as gateway from "@/services/collab-gateway"
import type {
  LiveAction,
  LiveOutputState,
  LiveResult,
} from "@/types/collab-session"

import type { BroadcastState } from "../broadcast/types"
import { useBroadcastStore } from "../broadcast-store"
import {
  pushLiveNotice,
  setLiveDriver,
  useCollabLiveStore,
} from "../collab-live-store"
import { setLiveIntercept } from "../live-intercept"
import { useScheduleStore } from "../schedule-store"
import * as clientEditing from "./client-editing"

/**
 * The collaborator side of going live together. While joined, the host owns
 * the audience output, so Take / Go Live, blank, clear and alerts become
 * requests to the host (through the {@link setLiveIntercept} choke points in
 * the broadcast and alert stores). What can be asked for:
 *  - an item of the shared schedule (staged from the schedule), with its
 *    slide for decks
 *  - a verse staged from this machine's Bible panel
 *  - blank / clear, and alerts
 * Slides, media and web pages from this machine's own library aren't on the
 * host; they need adding to the shared schedule first.
 *
 * The host's output is mirrored locally (`mirrorOutput`), so this machine's
 * Live panel and stage monitor show what the audience sees.
 */

export interface ClientLiveDeps {
  getSession: () => { joined: boolean; sessionScheduleId: string | null }
}

let deps: ClientLiveDeps | null = null
let ref = 0

function send(action: LiveAction) {
  const clientId = clientEditing.clientId()
  if (!clientId) return
  const request = { clientId, ref: ++ref, action }
  clientEditing.sendAfterEdits(() => gateway.sendLive(request))
}

/** What the staged preview is, as something the host can show. */
function take(s: BroadcastState): boolean {
  const session = deps?.getSession()
  if (!session?.joined) return false
  const sched = useScheduleStore.getState()
  const hostScheduleId = clientEditing.currentView()?.id
  if (
    s.previewSource === "schedule" &&
    sched.activeScheduleId === session.sessionScheduleId &&
    sched.activeItemIndex !== null &&
    hostScheduleId
  ) {
    const item = sched.getActiveSchedule()?.items[sched.activeItemIndex]
    if (item) {
      send({
        type: "item",
        scheduleId: hostScheduleId,
        itemId: item.id,
        slideIndex: sched.activeSlideIndex,
      })
      return true
    }
  }
  if (s.previewVerse && !s.previewSlide && !s.previewMedia && !s.previewWeb) {
    send({ type: "verse", verse: s.previewVerse })
    return true
  }
  pushLiveNotice({ kind: "blocked", reason: "not-on-schedule" })
  return true
}

/** What the host said about one of this collaborator's go-live requests. */
export function receiveLiveResult(result: LiveResult) {
  const { waiting } = useCollabLiveStore.getState()
  switch (result.type) {
    case "liveApplied":
      if (waiting?.ref === result.ref) {
        useCollabLiveStore.setState({ waiting: null })
      }
      pushLiveNotice({ kind: "applied", urgent: result.urgent })
      break
    case "liveRequested":
      useCollabLiveStore.setState({
        waiting: { ref: result.ref, requestId: result.requestId },
      })
      pushLiveNotice({ kind: "requested" })
      break
    case "liveApproved":
      if (waiting?.ref === result.ref) {
        useCollabLiveStore.setState({ waiting: null })
      }
      pushLiveNotice({ kind: "approved" })
      break
    case "liveDenied":
      if (waiting?.ref === result.ref) {
        useCollabLiveStore.setState({ waiting: null })
      }
      pushLiveNotice({ kind: "denied", reason: result.reason })
      break
  }
}

/** Show the host's output on this machine (Live panel, stage monitor). */
export function mirrorOutput(output: LiveOutputState) {
  useBroadcastStore.getState().restoreOutput(output)
}

const OFF_AIR: LiveOutputState = {
  onAir: false,
  blackout: false,
  clear: false,
  verse: null,
  versePages: null,
  versePageIndex: 0,
  slide: null,
  media: null,
  web: null,
}

/** Start going-live handling for a joined session. Returns the teardown. */
export function startClientLive(next: ClientLiveDeps): () => void {
  deps = next
  ref = 0
  const disposeIntercept = setLiveIntercept({
    take,
    visibility: (change) => {
      if (!deps?.getSession().joined) return false
      send({ type: "visibility", ...change })
      return true
    },
    setOnAir: () => {
      if (!deps?.getSession().joined) return false
      pushLiveNotice({ kind: "blocked", reason: "host-owns-output" })
      return true
    },
    alert: (template, message) => {
      if (!deps?.getSession().joined) return false
      send({ type: "alert", template, message })
      return true
    },
  })
  // A collaborator only asks; answering is for co-hosts (relayed to the host).
  const disposeDriver = setLiveDriver({
    answerLiveRequest: (requestId, approve) =>
      void gateway
        .sendAdminAction({
          type: approve ? "approveLive" : "declineLive",
          requestId,
        })
        .catch(() => {}),
    undoLastPush: () => {},
  })
  return () => {
    disposeIntercept()
    disposeDriver()
    deps = null
    // The host's output was only borrowed: leave this machine off air.
    useBroadcastStore.getState().restoreOutput(OFF_AIR)
  }
}
