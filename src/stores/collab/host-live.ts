import * as collab from "@/lib/collab"
import * as gateway from "@/services/collab-gateway"
import type {
  ActivityOutcome,
  GoLiveRequest,
  LiveAction,
  LiveOutputState,
  LiveRefusal,
  LiveResult,
  LiveSummary,
  PeerInfo,
} from "@/types/collab-session"

import { useAlertStore } from "../alert-store"
import { useBroadcastStore } from "../broadcast-store"
import {
  pushPushNotice,
  setLiveDriver,
  useCollabLiveStore,
} from "../collab-live-store"
import { useCollabStore } from "../collab-store"
import { useScheduleStore } from "../schedule-store"
import { bind } from "./host-editing"
import { mediaBlocked } from "../live-intercept"

/**
 * The host side of going live together. A collaborator's request (an item of
 * the shared schedule, a verse, blank/clear, an alert) is decided with the
 * go-live table (`lib/collab/live.decideLive`): applied at once, applied as
 * an urgent push (and the host is told), held for the host's (or a
 * co-host's) approval, or refused. Every outcome is logged.
 *
 * Before applying a push the host's output is captured, so the host can put
 * it back with one click ("undo push"). Only the latest push is undoable,
 * and only until the host changes the output itself — after that, undoing
 * would also throw away the host's own change.
 */

interface Snapshot {
  output: LiveOutputState
  scheduleId: string | null
  itemId: string | null
  slideIndex: number | null
}

interface HostLive {
  /** clientId → last request ref handled. */
  refs: Map<string, number>
  /** What was on air before the undoable push. */
  before: Snapshot | null
  /** > 0 while applying a push or an undo (their output changes are ours). */
  applying: number
  requestTimer: ReturnType<typeof setTimeout> | null
}

let host: HostLive | null = null

function sharedSchedule() {
  return useScheduleStore.getState().getActiveSchedule()
}

function snapshot(): Snapshot {
  const s = useScheduleStore.getState()
  const live = collab.buildLiveState(
    s.getActiveSchedule(),
    s.activeItemIndex,
    s.activeSlideIndex
  )
  return {
    output: collab.captureOutput(useBroadcastStore.getState()),
    scheduleId: live.scheduleId,
    itemId: live.itemId,
    slideIndex: live.slideIndex,
  }
}

function send(connId: string, result: LiveResult) {
  void gateway.sendOpResult(connId, result).catch(() => false)
}

function log(
  name: string,
  deviceId: string | null,
  summary: LiveSummary,
  outcome: ActivityOutcome,
  by?: string | null
): string {
  const id = crypto.randomUUID()
  useCollabLiveStore.setState((s) => ({
    activity: collab.appendActivity(s.activity, {
      id,
      at: Date.now(),
      name,
      deviceId,
      summary,
      outcome,
      ...(by !== undefined ? { by } : {}),
    }),
  }))
  return id
}

/** Put the action on the host's output, or say why it can't. */
async function applyAction(action: LiveAction): Promise<true | LiveRefusal> {
  switch (action.type) {
    case "item": {
      const schedule = useScheduleStore.getState()
      const shared = schedule.getActiveSchedule()
      if (!shared || shared.id !== action.scheduleId) return "unavailable"
      const index = shared.items.findIndex((i) => i.id === action.itemId)
      if (index < 0) return "unavailable"
      if (mediaBlocked(shared.items[index]!)) return "syncing"
      if (action.slideIndex !== null) {
        await schedule.presentItemSlideLive(index, action.slideIndex)
      } else {
        await schedule.presentLive(index)
      }
      return true
    }
    case "verse":
      useBroadcastStore.getState().takeVerseLive(action.verse, "manual")
      return true
    case "visibility":
      useBroadcastStore.getState().setVisibility(action)
      return true
    case "alert":
      useAlertStore.getState().showAlertWith(action.template, action.message)
      return true
  }
}

/** Apply a push, keep what it replaced for undo, and log it. */
async function push(
  req: Pick<GoLiveRequest, "connId" | "deviceId" | "ref" | "name" | "action">,
  summary: LiveSummary,
  outcome: "applied" | "urgent" | "approved",
  by?: string | null
) {
  if (!host) return
  const before = snapshot()
  host.applying++
  let result: true | LiveRefusal = "unavailable"
  try {
    result = await applyAction(req.action)
  } finally {
    if (host) host.applying--
  }
  if (!host) return
  if (result !== true) {
    send(req.connId, { type: "liveDenied", ref: req.ref, reason: result })
    log(req.name, req.deviceId, summary, "refused")
    return
  }
  const entryId = log(req.name, req.deviceId, summary, outcome, by)
  host.before = before
  useCollabLiveStore.setState({
    lastPush: { entryId, name: req.name, summary },
  })
  send(
    req.connId,
    outcome === "approved"
      ? { type: "liveApproved", ref: req.ref }
      : { type: "liveApplied", ref: req.ref, urgent: outcome === "urgent" }
  )
  if (outcome === "urgent") {
    pushPushNotice({ entryId, name: req.name, summary })
  }
}

function scheduleExpiry() {
  if (!host) return
  if (host.requestTimer) clearTimeout(host.requestTimer)
  host.requestTimer = null
  const delay = collab.nextExpiry(
    useCollabLiveStore.getState().liveRequests,
    Date.now()
  )
  if (delay !== null) host.requestTimer = setTimeout(expire, delay)
}

function expire() {
  if (!host) return
  host.requestTimer = null
  const { expired, rest } = collab.takeExpired(
    useCollabLiveStore.getState().liveRequests,
    Date.now()
  )
  if (expired.length > 0) {
    useCollabLiveStore.setState({ liveRequests: rest })
    const approve =
      collab.timeoutDecision(useCollabStore.getState().policy) === "allow"
    for (const r of expired) {
      if (approve) {
        void push(r, r.summary, "approved", null)
      } else {
        send(r.connId, { type: "liveDenied", ref: r.ref, reason: "timed-out" })
        log(r.name, r.deviceId, r.summary, "timed-out")
      }
    }
  }
  scheduleExpiry()
}

/** A collaborator's go-live request, relayed from an accepted peer. */
export function handleLiveRequest(peer: PeerInfo, raw: unknown) {
  if (!host) return
  const req = collab.parseLiveRequest(raw)
  if (!req || !bind(peer.connId, req.clientId, peer.deviceId)) return
  if (req.ref <= (host.refs.get(req.clientId) ?? 0)) return
  host.refs.set(req.clientId, req.ref)

  const { policy } = useCollabStore.getState()
  const name = collab.participantName(peer.userName, peer.deviceName)
  const decision = collab.decideLive(
    policy,
    collab.findDevice(policy, peer.deviceId),
    req.action,
    sharedSchedule()
  )
  const base = {
    connId: peer.connId,
    deviceId: peer.deviceId,
    ref: req.ref,
    name,
    action: req.action,
  }
  switch (decision.kind) {
    case "reject":
      send(peer.connId, {
        type: "liveDenied",
        ref: req.ref,
        reason: decision.reason,
      })
      if (decision.summary) {
        log(name, peer.deviceId, decision.summary, "refused")
      }
      return
    case "apply":
    case "urgent":
      void push(
        base,
        decision.summary,
        decision.kind === "urgent" ? "urgent" : "applied"
      )
      return
    case "request": {
      // One request per person at a time: a newer one replaces the older.
      const all = useCollabLiveStore.getState().liveRequests
      const older = all.filter((r) => r.clientId === req.clientId)
      for (const r of older) {
        send(r.connId, { type: "liveDenied", ref: r.ref, reason: "superseded" })
        log(r.name, r.deviceId, r.summary, "superseded")
      }
      const now = Date.now()
      const request: GoLiveRequest = {
        ...base,
        requestId: crypto.randomUUID(),
        clientId: req.clientId,
        summary: decision.summary,
        createdAt: now,
        expiresAt: now + policy.approvalTimeout.seconds * 1000,
      }
      useCollabLiveStore.setState({
        liveRequests: [
          ...all.filter((r) => r.clientId !== req.clientId),
          request,
        ],
      })
      send(peer.connId, {
        type: "liveRequested",
        ref: req.ref,
        requestId: request.requestId,
      })
      scheduleExpiry()
    }
  }
}

/**
 * Answer a go-live request. `by` is who answered (null for the host). An
 * approved request is re-checked: the item may have left the schedule since.
 */
export function answerLiveRequest(
  requestId: string,
  approve: boolean,
  by: string | null = null
) {
  if (!host) return
  const { request, rest } = collab.takeRequest(
    useCollabLiveStore.getState().liveRequests,
    requestId
  )
  if (!request) return
  useCollabLiveStore.setState({ liveRequests: rest })
  scheduleExpiry()
  if (!approve) {
    send(request.connId, {
      type: "liveDenied",
      ref: request.ref,
      reason: "declined",
    })
    log(request.name, request.deviceId, request.summary, "declined", by)
    return
  }
  const summary = collab.liveSummary(request.action, sharedSchedule())
  if (!summary) {
    send(request.connId, {
      type: "liveDenied",
      ref: request.ref,
      reason: "unavailable",
    })
    log(request.name, request.deviceId, request.summary, "refused")
    return
  }
  void push(request, summary, "approved", by)
}

/** Put back what was on air before the last collaborator push. */
export function undoLastPush() {
  if (!host?.before) return
  const { lastPush } = useCollabLiveStore.getState()
  const before = host.before
  host.before = null
  host.applying++
  try {
    useBroadcastStore.getState().restoreOutput(before.output)
    const schedule = useScheduleStore.getState()
    const shared = schedule.getActiveSchedule()
    if (shared && shared.id === before.scheduleId) {
      const index =
        before.itemId === null
          ? -1
          : shared.items.findIndex((i) => i.id === before.itemId)
      useScheduleStore.setState({
        activeItemIndex: index >= 0 ? index : null,
        activeSlideIndex: index >= 0 ? before.slideIndex : null,
      })
    }
  } finally {
    host.applying--
  }
  useCollabLiveStore.setState({ lastPush: null })
  if (lastPush) {
    log(lastPush.name, null, lastPush.summary, "undone", null)
  }
}

/** A connection ended: its waiting requests go with it. */
export function peerLeft(connId: string) {
  if (!host) return
  const { rest } = collab.takeForConn(
    useCollabLiveStore.getState().liveRequests,
    connId
  )
  useCollabLiveStore.setState({ liveRequests: rest })
  scheduleExpiry()
}

/** Start going-live handling on the host. Returns the teardown. */
export function startHostLive(): () => void {
  host = {
    refs: new Map(),
    before: null,
    applying: 0,
    requestTimer: null,
  }
  const disposeDriver = setLiveDriver({
    answerLiveRequest: (requestId, approve) =>
      answerLiveRequest(requestId, approve),
    undoLastPush,
  })
  // The host changing the output itself ends the undo window.
  const unsubBroadcast = useBroadcastStore.subscribe((s, prev) => {
    if (!host || host.applying > 0 || !host.before) return
    if (collab.outputChanged(s, prev)) {
      host.before = null
      useCollabLiveStore.setState({ lastPush: null })
    }
  })
  return () => {
    if (host?.requestTimer) clearTimeout(host.requestTimer)
    unsubBroadcast()
    host = null
    disposeDriver()
  }
}
