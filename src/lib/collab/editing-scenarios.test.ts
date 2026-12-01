import { describe, expect, it } from "vitest"

import type { DeviceRecord } from "@/types/collab"
import type {
  ItemLock,
  OpResult,
  SessionSnapshot,
} from "@/types/collab-session"
import type { ScheduleItem, ServiceSchedule } from "@/types/schedule"
import type { ScheduleOp } from "@/types/schedule-ops"

import { setEditing } from "./locks"
import {
  acknowledge,
  assignSeqs,
  dropSeq,
  queueEdit,
  rebase,
  type PendingEdit,
} from "./mirror"
import { applyOp } from "./ops"
import { createDefaultPolicy } from "./policy"
import { decideRemoteOp, parseOpRequest, stampOp } from "./remote-ops"

/**
 * Shared editing end to end, without a network: a host sequencer built from
 * the same pure pieces the host app uses (`decideRemoteOp`, `applyOp`, acks
 * in snapshots) and collaborators built from the mirror (`queueEdit`,
 * `rebase`, `acknowledge`). Messages are delivered in many random orders;
 * whatever the order, everyone must end up with the host's schedule, and no
 * accepted edit may be lost.
 */

type ToHost = { from: string; payload: unknown }
type ToClient =
  | { kind: "snapshot"; snapshot: SessionSnapshot }
  | { kind: "result"; result: OpResult }

const device = (deviceId: string): DeviceRecord => ({
  deviceId,
  name: deviceId,
  userName: null,
  role: "editor",
  urgentPush: false,
  blocked: false,
  lastSeenAt: null,
})

class Host {
  schedules: ServiceSchedule[]
  acks: Record<string, number> = {}
  locks: ItemLock[] = []
  inbox: ToHost[] = []
  outboxes = new Map<string, ToClient[]>()
  policy = createDefaultPolicy("123456")
  clock = 1000

  constructor(schedule: ServiceSchedule) {
    this.schedules = [schedule]
  }

  connect(clientId: string) {
    this.outboxes.set(clientId, [])
    this.publish()
  }

  publish() {
    const snapshot: SessionSnapshot = {
      schedule: structuredClone(this.schedules[0]!),
      acks: { ...this.acks },
    }
    for (const box of this.outboxes.values())
      box.push({ kind: "snapshot", snapshot })
  }

  /** Process one message from a collaborator. */
  step() {
    const msg = this.inbox.shift()
    if (!msg) return false
    const req = parseOpRequest(msg.payload)
    if (!req || req.seq <= (this.acks[req.clientId] ?? 0)) return true
    this.acks[req.clientId] = req.seq
    const decision = decideRemoteOp({
      policy: this.policy,
      device: device(msg.from),
      ctx: { isServiceLive: false },
      shared: this.schedules[0],
      locks: this.locks,
      senderId: req.clientId,
      op: req.op,
    })
    if (decision.kind === "apply") {
      this.schedules = applyOp(this.schedules, stampOp(req.op, ++this.clock))
    } else if (decision.kind === "reject") {
      this.outboxes.get(req.clientId)!.push({
        kind: "result",
        result: { type: "rejected", seq: req.seq, reason: decision.reason },
      })
    }
    this.publish()
    return true
  }
}

class Client {
  base: ServiceSchedule | null = null
  pending: PendingEdit[] = []
  nextSeq = 1
  view: ServiceSchedule | null = null
  rejected: number[] = []
  readonly id: string
  readonly host: Host

  constructor(id: string, host: Host) {
    this.id = id
    this.host = host
    host.connect(id)
  }

  /** A local edit: shows at once, queued for the host. */
  edit(op: ScheduleOp) {
    this.pending = queueEdit(this.pending, op, true, 0)
    if (this.view) this.view = applyOp([this.view], op)[0]!
  }

  flush() {
    const sent = assignSeqs(this.pending, this.nextSeq)
    this.pending = sent.pending
    this.nextSeq = sent.nextSeq
    for (const { seq, op } of sent.toSend) {
      this.host.inbox.push({
        from: this.id,
        payload: JSON.parse(JSON.stringify({ clientId: this.id, seq, op })),
      })
    }
  }

  /** Handle one message from the host. */
  step() {
    const msg = this.host.outboxes.get(this.id)!.shift()
    if (!msg) return false
    if (msg.kind === "snapshot") {
      this.base = msg.snapshot.schedule
      this.pending = acknowledge(this.pending, msg.snapshot.acks?.[this.id])
    } else if (msg.result.type === "rejected") {
      this.rejected.push(msg.result.seq)
      this.pending = dropSeq(this.pending, msg.result.seq)
    }
    this.view = rebase(this.base, this.pending)
    return true
  }
}

/** mulberry32 */
function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const item = (id: string, label = id): ScheduleItem => ({
  id,
  type: "header",
  label,
  order: 0,
})

const start: ServiceSchedule = {
  id: "s",
  name: "Sunday",
  createdAt: 0,
  updatedAt: 0,
  items: ["a", "b", "c", "d"].map((id, order) => ({ ...item(id), order })),
}

/** Deliver everything in a random order until the system is quiet. */
function settle(rand: () => number, host: Host, clients: Client[]) {
  for (const c of clients) c.flush()
  for (let guard = 0; guard < 10_000; guard++) {
    const ready = [
      ...(host.inbox.length ? [() => host.step()] : []),
      ...clients
        .filter((c) => host.outboxes.get(c.id)!.length > 0)
        .map((c) => () => c.step()),
    ]
    if (ready.length === 0) return
    ready[Math.floor(rand() * ready.length)]!()
  }
  throw new Error("did not settle")
}

const shape = (sc: ServiceSchedule | null) =>
  sc?.items.map((i) => [i.id, i.label, i.notes ?? null])

function randomEdit(
  rand: () => number,
  view: ServiceSchedule,
  tag: string
): ScheduleOp {
  const pick = () => view.items[Math.floor(rand() * view.items.length)]
  const base = { scheduleId: "s", at: 0 }
  const r = rand()
  if (view.items.length === 0 || r < 0.2) {
    return { type: "appendItem", ...base, item: item(tag) }
  }
  if (r < 0.35) {
    return {
      type: "insertItem",
      ...base,
      item: item(tag),
      beforeItemId: pick()!.id,
    }
  }
  if (r < 0.5) return { type: "removeItems", ...base, itemIds: [pick()!.id] }
  if (r < 0.7) {
    return {
      type: "moveItem",
      ...base,
      itemId: pick()!.id,
      beforeItemId: rand() < 0.3 ? null : pick()!.id,
    }
  }
  return {
    type: "updateItem",
    ...base,
    itemId: pick()!.id,
    patch: rand() < 0.5 ? { label: tag } : { notes: tag },
  }
}

describe("shared editing against the host sequencer", () => {
  it("two collaborators editing at once converge on the host's schedule", () => {
    for (let seed = 1; seed <= 60; seed++) {
      const rand = rng(seed)
      const host = new Host(structuredClone(start))
      const ada = new Client("ada", host)
      const ben = new Client("ben", host)
      settle(rand, host, [ada, ben])

      for (let round = 0; round < 8; round++) {
        for (const c of [ada, ben]) {
          const edits = 1 + Math.floor(rand() * 3)
          for (let e = 0; e < edits; e++) {
            c.edit(randomEdit(rand, c.view!, `${c.id}-${round}-${e}`))
          }
          // Sometimes flush mid-round, so edits interleave on the wire.
          if (rand() < 0.5) c.flush()
        }
        if (rand() < 0.5) settle(rand, host, [ada, ben])
      }
      settle(rand, host, [ada, ben])

      const truth = shape(host.schedules[0]!)
      expect([seed, shape(ada.view)]).toEqual([seed, truth])
      expect([seed, shape(ben.view)]).toEqual([seed, truth])
      expect(ada.pending).toEqual([])
      expect(ben.pending).toEqual([])
      expect([ada.rejected, ben.rejected]).toEqual([[], []])
    }
  })

  it("edits to different fields of the same item both survive", () => {
    const host = new Host(structuredClone(start))
    const ada = new Client("ada", host)
    const ben = new Client("ben", host)
    const rand = rng(7)
    settle(rand, host, [ada, ben])
    ada.edit({
      type: "updateItem",
      scheduleId: "s",
      itemId: "a",
      patch: { label: "Welcome" },
      at: 0,
    })
    ben.edit({
      type: "updateItem",
      scheduleId: "s",
      itemId: "a",
      patch: { notes: "Mic 2" },
      at: 0,
    })
    settle(rand, host, [ada, ben])
    for (const sc of [host.schedules[0]!, ada.view!, ben.view!]) {
      expect(sc.items[0]).toMatchObject({ label: "Welcome", notes: "Mic 2" })
    }
  })

  it("the same field: the host's order decides, and everyone agrees", () => {
    const host = new Host(structuredClone(start))
    const ada = new Client("ada", host)
    const ben = new Client("ben", host)
    settle(rng(1), host, [ada, ben])
    ada.edit({
      type: "updateItem",
      scheduleId: "s",
      itemId: "a",
      patch: { label: "Ada's" },
      at: 0,
    })
    ben.edit({
      type: "updateItem",
      scheduleId: "s",
      itemId: "a",
      patch: { label: "Ben's" },
      at: 0,
    })
    ada.flush()
    ben.flush() // Ben's arrives second, so it wins.
    while (host.step()) {
      /* sequence */
    }
    settle(rng(2), host, [ada, ben])
    for (const sc of [host.schedules[0]!, ada.view!, ben.view!]) {
      expect(sc.items[0]!.label).toBe("Ben's")
    }
  })

  it("an edit to an item someone else is editing rolls back", () => {
    const host = new Host(structuredClone(start))
    const ada = new Client("ada", host)
    const ben = new Client("ben", host)
    const rand = rng(3)
    settle(rand, host, [ada, ben])
    host.locks = setEditing([], { id: "ada", name: "Ada" }, "b", 0).locks

    ben.edit({
      type: "updateItem",
      scheduleId: "s",
      itemId: "b",
      patch: { label: "Ben's" },
      at: 0,
    })
    ben.edit({
      type: "updateItem",
      scheduleId: "s",
      itemId: "c",
      patch: { label: "fine" },
      at: 0,
    })
    expect(ben.view!.items[1]!.label).toBe("Ben's") // optimistic
    settle(rand, host, [ada, ben])

    expect(ben.rejected).toEqual([1])
    for (const sc of [host.schedules[0]!, ada.view!, ben.view!]) {
      expect(sc.items.map((i) => i.label)).toEqual(["a", "b", "fine", "d"])
    }
  })

  it("an edit to an item another collaborator removed is harmless", () => {
    const host = new Host(structuredClone(start))
    const ada = new Client("ada", host)
    const ben = new Client("ben", host)
    const rand = rng(4)
    settle(rand, host, [ada, ben])
    ada.edit({ type: "removeItems", scheduleId: "s", itemIds: ["b"], at: 0 })
    ben.edit({
      type: "updateItem",
      scheduleId: "s",
      itemId: "b",
      patch: { label: "x" },
      at: 0,
    })
    ben.edit({
      type: "moveItem",
      scheduleId: "s",
      itemId: "b",
      beforeItemId: null,
      at: 0,
    })
    ada.flush()
    while (host.step()) {
      /* Ada's removal lands first */
    }
    settle(rand, host, [ada, ben])
    for (const sc of [host.schedules[0]!, ada.view!, ben.view!]) {
      expect(sc.items.map((i) => i.id)).toEqual(["a", "c", "d"])
    }
  })
})
