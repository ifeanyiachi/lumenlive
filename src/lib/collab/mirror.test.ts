import { describe, expect, it } from "vitest"

import type { ScheduleItem, ServiceSchedule } from "@/types/schedule"
import type { ScheduleOp } from "@/types/schedule-ops"

import {
  acknowledge,
  assignSeqs,
  dropSeq,
  EDIT_COALESCE_MS,
  EDIT_MAX_WAIT_MS,
  flushDelay,
  queueEdit,
  rebase,
  type PendingEdit,
} from "./mirror"

const item = (id: string): ScheduleItem => ({
  id,
  type: "header",
  label: id,
  order: 0,
})

const base: ServiceSchedule = {
  id: "s",
  name: "Sunday",
  createdAt: 0,
  updatedAt: 0,
  items: [item("a"), item("b")],
}

const update = (
  itemId: string,
  patch: Partial<ScheduleItem>
): Extract<ScheduleOp, { type: "updateItem" }> => ({
  type: "updateItem",
  scheduleId: "s",
  itemId,
  patch,
  at: 0,
})

describe("queueEdit / flushDelay", () => {
  it("merges a gesture's updates to one item while unsent", () => {
    let p = queueEdit([], update("a", { label: "H" }), true, 0)
    p = queueEdit(p, update("a", { label: "He", notes: "n" }), true, 100)
    expect(p).toHaveLength(1)
    expect(p[0]!.op).toMatchObject({ patch: { label: "He", notes: "n" } })
    expect(p[0]).toMatchObject({ queuedAt: 0, changedAt: 100 })
  })

  it("does not merge into a sent edit, another item, or across optimism", () => {
    let p = queueEdit([], update("a", { label: "x" }), true, 0)
    p = assignSeqs(p, 1).pending
    p = queueEdit(p, update("a", { label: "y" }), true, 0)
    p = queueEdit(p, update("b", { label: "z" }), true, 0)
    p = queueEdit(p, update("b", { label: "w" }), false, 0)
    expect(p).toHaveLength(4)
  })

  it("holds a lone update until the gesture pauses, but not forever", () => {
    let p = queueEdit([], update("a", { label: "x" }), true, 0)
    expect(flushDelay(p, 0)).toBe(EDIT_COALESCE_MS)
    expect(flushDelay(p, EDIT_COALESCE_MS)).toBe(0)
    // A long drag keeps changing it: max wait still applies.
    for (let t = 100; t < EDIT_MAX_WAIT_MS; t += 100) {
      p = queueEdit(p, update("a", { label: `x${t}` }), true, t)
    }
    expect(flushDelay(p, EDIT_MAX_WAIT_MS)).toBe(0)
  })

  it("sends anything else at once, and nothing when all is sent", () => {
    const remove: ScheduleOp = {
      type: "removeItems",
      scheduleId: "s",
      itemIds: ["a"],
      at: 0,
    }
    let p = queueEdit([], remove, true, 0)
    expect(flushDelay(p, 0)).toBe(0)
    p = assignSeqs(p, 1).pending
    expect(flushDelay(p, 0)).toBeNull()
    // An update followed by another op ends the gesture: both go now.
    p = queueEdit(p, update("a", { label: "x" }), true, 0)
    p = queueEdit(p, remove, true, 0)
    expect(flushDelay(p, 0)).toBe(0)
  })
})

describe("assignSeqs / acknowledge / dropSeq", () => {
  it("numbers queued edits in order and acks drop them", () => {
    let p: PendingEdit[] = []
    p = queueEdit(p, update("a", { label: "1" }), true, 0)
    p = queueEdit(p, update("b", { label: "2" }), true, 0)
    const sent = assignSeqs(p, 5)
    expect(sent.toSend.map((s) => s.seq)).toEqual([5, 6])
    expect(sent.nextSeq).toBe(7)
    expect(assignSeqs(sent.pending, 7).toSend).toEqual([])

    expect(acknowledge(sent.pending, 5).map((x) => x.seq)).toEqual([6])
    expect(acknowledge(sent.pending, undefined)).toBe(sent.pending)
    expect(dropSeq(sent.pending, 6).map((x) => x.seq)).toEqual([5])
  })
})

describe("rebase", () => {
  it("replays optimistic edits on the host's snapshot", () => {
    let p = queueEdit([], update("a", { label: "mine" }), true, 0)
    p = queueEdit(
      p,
      { type: "appendItem", scheduleId: "s", item: item("n"), at: 0 },
      true,
      0
    )
    const view = rebase(base, p)!
    expect(view.items.map((i) => [i.id, i.label])).toEqual([
      ["a", "mine"],
      ["b", "b"],
      ["n", "n"],
    ])
  })

  it("skips edits waiting for approval and edits for other schedules", () => {
    let p = queueEdit([], update("a", { label: "asked" }), false, 0)
    p = queueEdit(
      p,
      { ...update("b", { label: "x" }), scheduleId: "old" },
      true,
      0
    )
    expect(rebase(base, p)).toEqual(base)
  })

  it("never shows an added item twice when the snapshot already has it", () => {
    const withN = { ...base, items: [...base.items, item("n")] }
    const p = queueEdit(
      [],
      { type: "appendItem", scheduleId: "s", item: item("n"), at: 0 },
      true,
      0
    )
    expect(rebase(withN, p)!.items.map((i) => i.id)).toEqual(["a", "b", "n"])
  })

  it("is null without a snapshot", () => {
    expect(rebase(null, [])).toBeNull()
  })
})

describe("renaming the service", () => {
  it("sends one rename per typing burst", () => {
    const rename = (name: string): ScheduleOp => ({
      type: "renameSchedule",
      scheduleId: "s",
      name,
      at: 0,
    })
    let p = queueEdit([], rename("E"), true, 0)
    p = queueEdit(p, rename("Ev"), true, 50)
    p = queueEdit(p, rename("Eve"), true, 100)
    expect(p.map((x) => x.op)).toEqual([rename("Eve")])
    expect(flushDelay(p, 100)).toBe(EDIT_COALESCE_MS)
  })
})
