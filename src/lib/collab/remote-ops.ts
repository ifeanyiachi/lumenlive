import type { CollabContext, CollabPolicy, DeviceRecord } from "@/types/collab"
import type {
  EditSummary,
  ItemLock,
  OpRejection,
  OpRequest,
} from "@/types/collab-session"
import type {
  ScheduleItem,
  ScheduleItemType,
  ServiceSchedule,
} from "@/types/schedule"
import type { ScheduleOp, ScheduleOpType } from "@/types/schedule-ops"

import { lockConflict } from "./locks"
import { parseResources } from "./resources"
import { canEdit } from "./policy"

/**
 * Collaborators' schedule edits, as the host receives them. Everything that
 * arrives over the network is validated here before it gets near the store,
 * and {@link decideRemoteOp} is the one place the host decides whether an
 * edit is applied, sent for approval, or refused.
 *
 * Collaborators may only change *items* of the shared schedule (and its
 * name). Creating or deleting schedules and per-service device exclusions
 * stay with the host (and co-hosts, through admin actions).
 */

/** The op types a collaborator may send. */
export const REMOTE_OP_TYPES: readonly ScheduleOpType[] = [
  "appendItem",
  "insertItem",
  "removeItems",
  "updateItem",
  "moveItem",
  "renameSchedule",
]

const ITEM_TYPES: readonly ScheduleItemType[] = [
  "scripture",
  "slide",
  "media",
  "header",
  "web",
  "song",
  "lexicon",
]

/**
 * Item fields an update may never touch: identity, kind and position belong
 * to the ops that manage them (a patched `id` would corrupt the schedule).
 */
const PROTECTED_PATCH_KEYS = new Set(["id", "type", "order"])

const MAX_ID_LENGTH = 200
const MAX_NAME_LENGTH = 500
/** More than any real schedule; bounds work done for one message. */
const MAX_ITEMS_PER_OP = 2000

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

function id(v: unknown): string | null {
  return typeof v === "string" && v !== "" && v.length <= MAX_ID_LENGTH
    ? v
    : null
}

/** `null` is a valid anchor ("at the end"); `undefined` means malformed. */
function anchor(v: unknown): string | null | undefined {
  if (v === null) return null
  return id(v) ?? undefined
}

/**
 * The item's own content is the sender's business (the host renders it like
 * any item it created itself); only the fields every item relies on are
 * checked.
 */
function parseItem(raw: unknown): ScheduleItem | null {
  if (!isRecord(raw)) return null
  if (!id(raw.id)) return null
  if (!ITEM_TYPES.includes(raw.type as ScheduleItemType)) return null
  if (typeof raw.label !== "string") return null
  return { ...raw, order: 0 } as unknown as ScheduleItem
}

function parsePatch(raw: unknown): Partial<ScheduleItem> | null {
  if (!isRecord(raw)) return null
  const patch: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (!PROTECTED_PATCH_KEYS.has(key)) patch[key] = value
  }
  if (typeof patch.label !== "undefined" && typeof patch.label !== "string")
    return null
  return Object.keys(patch).length > 0 ? (patch as Partial<ScheduleItem>) : null
}

/**
 * Validate one op from a collaborator. `at` is set to 0: the host stamps its
 * own clock with {@link stampOp}, never the sender's.
 */
export function parseRemoteOp(raw: unknown): ScheduleOp | null {
  if (!isRecord(raw)) return null
  const scheduleId = id(raw.scheduleId)
  if (!scheduleId) return null
  switch (raw.type) {
    case "appendItem": {
      const item = parseItem(raw.item)
      return item ? { type: "appendItem", scheduleId, item, at: 0 } : null
    }
    case "insertItem": {
      const item = parseItem(raw.item)
      const beforeItemId = anchor(raw.beforeItemId)
      return item && beforeItemId !== undefined
        ? { type: "insertItem", scheduleId, item, beforeItemId, at: 0 }
        : null
    }
    case "removeItems": {
      const ids = raw.itemIds
      if (!Array.isArray(ids) || ids.length === 0) return null
      if (ids.length > MAX_ITEMS_PER_OP) return null
      const itemIds = ids.map(id)
      return itemIds.every((x): x is string => x !== null)
        ? { type: "removeItems", scheduleId, itemIds, at: 0 }
        : null
    }
    case "updateItem": {
      const itemId = id(raw.itemId)
      const patch = parsePatch(raw.patch)
      return itemId && patch
        ? { type: "updateItem", scheduleId, itemId, patch, at: 0 }
        : null
    }
    case "moveItem": {
      const itemId = id(raw.itemId)
      const beforeItemId = anchor(raw.beforeItemId)
      return itemId && beforeItemId !== undefined
        ? { type: "moveItem", scheduleId, itemId, beforeItemId, at: 0 }
        : null
    }
    case "renameSchedule": {
      const name = raw.name
      return typeof name === "string" && name.length <= MAX_NAME_LENGTH
        ? { type: "renameSchedule", scheduleId, name, at: 0 }
        : null
    }
    default:
      return null
  }
}

/** Validate an edit request from the network; malformed ones are `null`. */
export function parseOpRequest(raw: unknown): OpRequest | null {
  if (!isRecord(raw)) return null
  const clientId = id(raw.clientId)
  const seq = raw.seq
  if (!clientId || typeof seq !== "number") return null
  if (!Number.isSafeInteger(seq) || seq < 1) return null
  const op = parseRemoteOp(raw.op)
  if (!op) return null
  return raw.resources === undefined
    ? { clientId, seq, op }
    : { clientId, seq, op, resources: parseResources(raw.resources) }
}

/** The op with its timestamp replaced (ops without one are returned as-is). */
export function stampOp(op: ScheduleOp, at: number): ScheduleOp {
  return "at" in op ? { ...op, at } : op
}

/**
 * The op aimed at another schedule id — collaborators keep the shared
 * schedule under a local id (`merge.sessionScheduleId`) and send ops with the
 * host's id. `addSchedule` carries no schedule id and is returned as-is.
 */
export function retargetOp(op: ScheduleOp, scheduleId: string): ScheduleOp {
  return op.type === "addSchedule" ? op : { ...op, scheduleId }
}

/**
 * Items whose *content* an op changes, for lock checks. Moving an item, or
 * adding a new one, doesn't change anyone's open editor, so neither counts.
 */
export function touchedItemIds(op: ScheduleOp): string[] {
  switch (op.type) {
    case "updateItem":
      return [op.itemId]
    case "removeItems":
      return op.itemIds
    default:
      return []
  }
}

/**
 * Whether a collaborator's op can apply to the shared schedule at all,
 * regardless of who sent it: it must be a collaborator op type, aim at the
 * shared schedule, and not add an item id that already exists (ids must stay
 * unique, or every id-addressed op becomes ambiguous). Also re-checked when
 * the host approves an edit some seconds after it arrived.
 */
export function opProblem(
  op: ScheduleOp,
  shared: ServiceSchedule | undefined
): OpRejection | null {
  if (!REMOTE_OP_TYPES.includes(op.type)) return "invalid"
  if (!shared || op.type === "addSchedule" || op.scheduleId !== shared.id) {
    return "not-shared"
  }
  if (op.type === "appendItem" || op.type === "insertItem") {
    if (shared.items.some((i) => i.id === op.item.id)) return "invalid"
  }
  return null
}

export interface RemoteOpInput {
  policy: CollabPolicy
  /** The sender's device record (undefined if the host doesn't know it). */
  device: DeviceRecord | undefined
  ctx: CollabContext
  /** The schedule the host is sharing. */
  shared: ServiceSchedule | undefined
  locks: readonly ItemLock[]
  /** The sender's participant id, to tell its own locks from others'. */
  senderId: string
  op: ScheduleOp
}

export type RemoteOpDecision =
  | { kind: "apply" }
  | { kind: "request" }
  | { kind: "reject"; reason: OpRejection; holderName?: string }

/**
 * What the host does with a collaborator's edit. Permission first (so a
 * refused device learns nothing about the schedule), then whether the edit
 * targets the shared schedule and still makes sense, then edit locks, and
 * finally whether the live-editing rule wants the host to approve it.
 */
export function decideRemoteOp(input: RemoteOpInput): RemoteOpDecision {
  const { policy, device, ctx, shared, locks, senderId, op } = input
  if (!device) return { kind: "reject", reason: "not-allowed" }
  const permission = canEdit(policy, device, ctx)
  if (permission === "deny") return { kind: "reject", reason: "not-allowed" }
  const problem = opProblem(op, shared)
  if (problem) return { kind: "reject", reason: problem }
  const conflict = lockConflict(locks, touchedItemIds(op), senderId)
  if (conflict) {
    return { kind: "reject", reason: "locked", holderName: conflict.holderName }
  }
  return permission === "request" ? { kind: "request" } : { kind: "apply" }
}

/** A translatable one-line description of an edit, for approval prompts. */
export function summarizeOp(
  op: ScheduleOp,
  schedule: ServiceSchedule | undefined
): EditSummary {
  const label = (itemId: string) =>
    schedule?.items.find((i) => i.id === itemId)?.label ?? null
  switch (op.type) {
    case "appendItem":
    case "insertItem":
      return { action: op.type, itemLabel: op.item.label, count: 1 }
    case "removeItems":
      return {
        action: op.type,
        itemLabel: label(op.itemIds[0]!),
        count: op.itemIds.length,
      }
    case "updateItem":
    case "moveItem":
      return { action: op.type, itemLabel: label(op.itemId), count: 1 }
    case "renameSchedule":
      return { action: op.type, itemLabel: op.name, count: 0 }
    default:
      return { action: op.type, itemLabel: null, count: 0 }
  }
}
