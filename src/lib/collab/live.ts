import type { AlertTemplate } from "@/types/alert"
import type { LiveMedia, LiveWeb, VerseRenderData } from "@/types/broadcast"
import type { CollabPolicy, DeviceRecord } from "@/types/collab"
import type {
  ActivityEntry,
  LiveAction,
  LiveOutputState,
  LiveRefusal,
  LiveRequest,
  LiveSummary,
} from "@/types/collab-session"
import type { ServiceSchedule } from "@/types/schedule"
import type { Slide } from "@/types/slide"

import { categoryForItem, decideGoLive } from "./policy"

/**
 * Going live together: collaborators ask the host to put something on its
 * output, and the host decides with the go-live table (`decideGoLive`). This
 * module validates those requests as they arrive off the network, describes
 * them for approval prompts and the activity log, and captures the host's
 * output as plain data (to broadcast it, and to put it back on "undo push").
 */

/** Same cap as transcripts: the log is for this service, not an archive. */
export const ACTIVITY_LIMIT = 500

const MAX_ID_LENGTH = 200
const MAX_TEXT_LENGTH = 20_000
const MAX_SEGMENTS = 500
/** An alert that stays up longer than an hour is a mistake, not a choice. */
const MAX_ALERT_DURATION_MS = 60 * 60 * 1000

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

function id(v: unknown): string | null {
  return typeof v === "string" && v !== "" && v.length <= MAX_ID_LENGTH
    ? v
    : null
}

function text(v: unknown, max = MAX_TEXT_LENGTH): string | null {
  return typeof v === "string" && v.length <= max ? v : null
}

function finite(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null
}

function oneOf<T extends string>(v: unknown, allowed: readonly T[]): T | null {
  return allowed.includes(v as T) ? (v as T) : null
}

/**
 * A verse as rendered: a reference and its segments. Styled spans are kept
 * as sent (they're display data); anything else is dropped.
 */
function parseVerse(raw: unknown): VerseRenderData | null {
  if (!isRecord(raw)) return null
  const reference = text(raw.reference, 500)
  const segments = raw.segments
  if (reference === null || !Array.isArray(segments)) return null
  if (segments.length === 0 || segments.length > MAX_SEGMENTS) return null
  const out: VerseRenderData["segments"] = []
  for (const seg of segments) {
    if (!isRecord(seg)) return null
    const segText = text(seg.text)
    if (segText === null) return null
    out.push({
      text: segText,
      ...(finite(seg.verseNumber) !== null
        ? { verseNumber: seg.verseNumber as number }
        : {}),
      ...(seg.isInterlinear === true ? { isInterlinear: true } : {}),
      ...(Array.isArray(seg.spans)
        ? { spans: seg.spans as VerseRenderData["segments"][number]["spans"] }
        : {}),
    })
  }
  return { reference, segments: out }
}

/** Rebuild an alert template from known fields only. */
function parseAlertTemplate(raw: unknown): AlertTemplate | null {
  if (!isRecord(raw)) return null
  const templateId = id(raw.id)
  const name = text(raw.name, 200)
  const style = oneOf(raw.style, ["banner", "lower-third", "fullscreen"])
  const position = oneOf(raw.position, ["top", "bottom"])
  const animation = oneOf(raw.animation, ["fade", "slide", "none"])
  const backgroundColor = text(raw.backgroundColor, 100)
  const textColor = text(raw.textColor, 100)
  const fontSize = finite(raw.fontSize)
  const duration = finite(raw.duration)
  if (
    !templateId ||
    name === null ||
    !style ||
    !position ||
    !animation ||
    backgroundColor === null ||
    textColor === null ||
    fontSize === null ||
    fontSize <= 0 ||
    fontSize > 1000 ||
    duration === null ||
    duration < 0 ||
    duration > MAX_ALERT_DURATION_MS
  ) {
    return null
  }
  const template: AlertTemplate = {
    id: templateId,
    name,
    style,
    position,
    animation,
    backgroundColor,
    textColor,
    fontSize,
    duration,
  }
  const fontFamily = text(raw.fontFamily, 200)
  if (fontFamily !== null) template.fontFamily = fontFamily
  const fontWeight = finite(raw.fontWeight)
  if (fontWeight !== null) template.fontWeight = fontWeight
  const icon = text(raw.icon, 100)
  if (icon !== null) template.icon = icon
  return template
}

function parseAction(raw: unknown): LiveAction | null {
  if (!isRecord(raw)) return null
  switch (raw.type) {
    case "item": {
      const scheduleId = id(raw.scheduleId)
      const itemId = id(raw.itemId)
      const slide = raw.slideIndex
      const slideIndex =
        slide === null || slide === undefined
          ? null
          : Number.isSafeInteger(slide) && (slide as number) >= 0
            ? (slide as number)
            : undefined
      return scheduleId && itemId && slideIndex !== undefined
        ? { type: "item", scheduleId, itemId, slideIndex }
        : null
    }
    case "verse": {
      const verse = parseVerse(raw.verse)
      return verse ? { type: "verse", verse } : null
    }
    case "visibility": {
      const blackout =
        typeof raw.blackout === "boolean" ? raw.blackout : undefined
      const clear = typeof raw.clear === "boolean" ? raw.clear : undefined
      if (blackout === undefined && clear === undefined) return null
      return {
        type: "visibility",
        ...(blackout !== undefined ? { blackout } : {}),
        ...(clear !== undefined ? { clear } : {}),
      }
    }
    case "alert": {
      const template = parseAlertTemplate(raw.template)
      const message = text(raw.message, 1000)
      return template && message !== null
        ? { type: "alert", template, message }
        : null
    }
    default:
      return null
  }
}

/** Validate a go-live request from the network; malformed ones are `null`. */
export function parseLiveRequest(raw: unknown): LiveRequest | null {
  if (!isRecord(raw)) return null
  const clientId = id(raw.clientId)
  const ref = raw.ref
  if (!clientId || !Number.isSafeInteger(ref) || (ref as number) < 1)
    return null
  const action = parseAction(raw.action)
  return action ? { clientId, ref: ref as number, action } : null
}

/**
 * What a request would show, or null when it can't go live at all: an item
 * that isn't in the shared schedule, or a section header.
 */
export function liveSummary(
  action: LiveAction,
  shared: ServiceSchedule | undefined
): LiveSummary | null {
  switch (action.type) {
    case "item": {
      if (!shared || action.scheduleId !== shared.id) return null
      const item = shared.items.find((i) => i.id === action.itemId)
      const category = item ? categoryForItem(item) : null
      return item && category ? { category, label: item.label } : null
    }
    case "verse":
      return { category: "scripture", label: action.verse.reference }
    case "visibility":
      return {
        category: "clear",
        label: null,
        visibility: action.blackout
          ? "blackout"
          : action.clear
            ? "clear"
            : null,
      }
    case "alert":
      return {
        category: "alert",
        label: action.message || action.template.name,
      }
  }
}

export type LiveDecision =
  | { kind: "apply" | "urgent" | "request"; summary: LiveSummary }
  | { kind: "reject"; reason: LiveRefusal; summary: LiveSummary | null }

/**
 * What the host does with a go-live request. Whether this device may go live
 * at all comes first (so a viewer learns nothing about the schedule); then
 * whether the request can show anything; then the go-live table.
 */
export function decideLive(
  policy: CollabPolicy,
  device: DeviceRecord | undefined,
  action: LiveAction,
  shared: ServiceSchedule | undefined
): LiveDecision {
  if (
    !device ||
    device.blocked ||
    (device.role !== "operator" && device.role !== "cohost")
  ) {
    return { kind: "reject", reason: "not-allowed", summary: null }
  }
  const summary = liveSummary(action, shared)
  if (!summary) return { kind: "reject", reason: "unavailable", summary }
  switch (decideGoLive(policy, device, summary.category)) {
    case "allow":
      return { kind: "apply", summary }
    case "urgent":
      return { kind: "urgent", summary }
    case "request":
      return { kind: "request", summary }
    case "deny":
      return { kind: "reject", reason: "not-allowed", summary }
  }
}

/** The broadcast-store fields that make up what the audience sees. */
export interface OutputFields {
  isLive: boolean
  blackout: boolean
  clearForeground: boolean
  liveVerse: VerseRenderData | null
  liveVersePages: VerseRenderData[] | null
  liveVersePageIndex: number
  liveSlide: Slide | null
  liveMedia: LiveMedia | null
  liveWeb: LiveWeb | null
}

export function captureOutput(b: OutputFields): LiveOutputState {
  return {
    onAir: b.isLive,
    blackout: b.blackout,
    clear: b.clearForeground,
    verse: b.liveVerse,
    versePages: b.liveVersePages,
    versePageIndex: b.liveVersePageIndex,
    slide: b.liveSlide,
    media: b.liveMedia,
    web: b.liveWeb,
  }
}

/** Whether any of the output fields changed identity (cheap change check). */
export function outputChanged(a: OutputFields, b: OutputFields): boolean {
  return (
    a.isLive !== b.isLive ||
    a.blackout !== b.blackout ||
    a.clearForeground !== b.clearForeground ||
    a.liveVerse !== b.liveVerse ||
    a.liveVersePages !== b.liveVersePages ||
    a.liveVersePageIndex !== b.liveVersePageIndex ||
    a.liveSlide !== b.liveSlide ||
    a.liveMedia !== b.liveMedia ||
    a.liveWeb !== b.liveWeb
  )
}

/** Add an entry, keeping the newest {@link ACTIVITY_LIMIT}. */
export function appendActivity(
  log: readonly ActivityEntry[],
  entry: ActivityEntry,
  limit: number = ACTIVITY_LIMIT
): ActivityEntry[] {
  const next = [...log, entry]
  return next.length > limit ? next.slice(-limit) : next
}
