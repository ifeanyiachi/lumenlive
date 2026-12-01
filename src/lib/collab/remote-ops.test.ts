import { describe, expect, it } from "vitest"

import type {
  CollabRole,
  DeviceRecord,
  EditingMode,
  LiveEditingMode,
} from "@/types/collab"
import type { ItemLock } from "@/types/collab-session"
import type { ServiceSchedule } from "@/types/schedule"
import type { ScheduleOp } from "@/types/schedule-ops"

import { canEdit, createDefaultPolicy } from "./policy"
import {
  decideRemoteOp,
  opProblem,
  parseOpRequest,
  parseRemoteOp,
  retargetOp,
  stampOp,
  summarizeOp,
  touchedItemIds,
} from "./remote-ops"

const shared: ServiceSchedule = {
  id: "s",
  name: "Sunday",
  createdAt: 0,
  updatedAt: 0,
  items: [
    { id: "a", type: "header", label: "Welcome", order: 0 },
    { id: "b", type: "header", label: "Sermon", order: 1 },
  ],
}

const header = (id: string) => ({ id, type: "header", label: id, order: 7 })

describe("parseRemoteOp", () => {
  it.each<[unknown, ScheduleOp]>([
    [
      { type: "appendItem", scheduleId: "s", item: header("n"), at: 99 },
      {
        type: "appendItem",
        scheduleId: "s",
        item: { ...header("n"), order: 0 },
        at: 0,
      } as ScheduleOp,
    ],
    [
      {
        type: "insertItem",
        scheduleId: "s",
        item: header("n"),
        beforeItemId: null,
      },
      {
        type: "insertItem",
        scheduleId: "s",
        item: { ...header("n"), order: 0 },
        beforeItemId: null,
        at: 0,
      } as ScheduleOp,
    ],
    [
      { type: "removeItems", scheduleId: "s", itemIds: ["a", "b"] },
      { type: "removeItems", scheduleId: "s", itemIds: ["a", "b"], at: 0 },
    ],
    [
      { type: "moveItem", scheduleId: "s", itemId: "a", beforeItemId: "b" },
      {
        type: "moveItem",
        scheduleId: "s",
        itemId: "a",
        beforeItemId: "b",
        at: 0,
      },
    ],
    [
      { type: "renameSchedule", scheduleId: "s", name: "Evening" },
      { type: "renameSchedule", scheduleId: "s", name: "Evening", at: 0 },
    ],
  ])("accepts %j and drops the sender's timestamp", (raw, expected) => {
    expect(parseRemoteOp(raw)).toEqual(expected)
  })

  it("strips identity and position from update patches", () => {
    expect(
      parseRemoteOp({
        type: "updateItem",
        scheduleId: "s",
        itemId: "a",
        patch: { id: "evil", type: "song", order: 3, label: "Hi", notes: "n" },
      })
    ).toEqual({
      type: "updateItem",
      scheduleId: "s",
      itemId: "a",
      patch: { label: "Hi", notes: "n" },
      at: 0,
    })
  })

  it.each([
    null,
    "op",
    { type: "appendItem", scheduleId: "s" },
    {
      type: "appendItem",
      scheduleId: "s",
      item: { id: "x", type: "nope", label: "" },
    },
    {
      type: "appendItem",
      scheduleId: "s",
      item: { id: "", type: "header", label: "" },
    },
    { type: "appendItem", scheduleId: "s", item: { id: "x", type: "header" } },
    { type: "insertItem", scheduleId: "s", item: header("n") },
    { type: "insertItem", scheduleId: "s", item: header("n"), beforeItemId: 3 },
    { type: "removeItems", scheduleId: "s", itemIds: [] },
    { type: "removeItems", scheduleId: "s", itemIds: ["a", 2] },
    { type: "updateItem", scheduleId: "s", itemId: "a", patch: { id: "x" } },
    { type: "updateItem", scheduleId: "s", itemId: "a", patch: { label: 4 } },
    { type: "updateItem", scheduleId: "s", itemId: "a", patch: [] },
    { type: "moveItem", scheduleId: "s", itemId: "a" },
    { type: "renameSchedule", scheduleId: "s", name: "x".repeat(501) },
    { type: "renameSchedule", scheduleId: "", name: "x" },
    // Schedule-level ops stay with the host.
    { type: "deleteSchedule", scheduleId: "s" },
    { type: "addSchedule", schedule: shared },
    {
      type: "setDeviceExcluded",
      scheduleId: "s",
      deviceId: "d",
      excluded: true,
    },
  ])("rejects %j", (raw) => {
    expect(parseRemoteOp(raw)).toBeNull()
  })
})

describe("parseOpRequest", () => {
  const op = { type: "removeItems", scheduleId: "s", itemIds: ["a"] }

  it("needs a client id and a positive integer seq", () => {
    expect(parseOpRequest({ clientId: "c", seq: 1, op })).toMatchObject({
      clientId: "c",
      seq: 1,
    })
    for (const bad of [
      { clientId: "", seq: 1, op },
      { clientId: "c", seq: 0, op },
      { clientId: "c", seq: 1.5, op },
      { clientId: "c", seq: "1", op },
      { clientId: "c", seq: 1, op: { type: "nope" } },
    ]) {
      expect(parseOpRequest(bad)).toBeNull()
    }
  })
})

describe("stampOp / retargetOp / touchedItemIds", () => {
  const remove: ScheduleOp = {
    type: "removeItems",
    scheduleId: "local",
    itemIds: ["a", "b"],
    at: 0,
  }

  it("re-stamps and re-targets", () => {
    expect(stampOp(remove, 42)).toMatchObject({ at: 42 })
    expect(retargetOp(remove, "s")).toMatchObject({ scheduleId: "s" })
    const add: ScheduleOp = { type: "addSchedule", schedule: shared }
    expect(stampOp(add, 1)).toBe(add)
    expect(retargetOp(add, "s")).toBe(add)
  })

  it("names the items whose content an op changes", () => {
    expect(touchedItemIds(remove)).toEqual(["a", "b"])
    expect(
      touchedItemIds({
        type: "updateItem",
        scheduleId: "s",
        itemId: "a",
        patch: {},
        at: 0,
      })
    ).toEqual(["a"])
    expect(
      touchedItemIds({
        type: "moveItem",
        scheduleId: "s",
        itemId: "a",
        beforeItemId: null,
        at: 0,
      })
    ).toEqual([])
  })
})

describe("decideRemoteOp", () => {
  const device = (role: CollabRole, blocked = false): DeviceRecord => ({
    deviceId: "d",
    name: "Laptop",
    userName: null,
    role,
    urgentPush: false,
    blocked,
    lastSeenAt: null,
  })
  const update: ScheduleOp = {
    type: "updateItem",
    scheduleId: "s",
    itemId: "a",
    patch: { label: "Hi" },
    at: 1,
  }
  const lockOnA: ItemLock = {
    itemId: "a",
    holderId: "other",
    holderName: "Ben",
    since: 0,
    refreshedAt: 0,
  }
  const base = {
    policy: createDefaultPolicy("123456"),
    device: device("editor"),
    ctx: { isServiceLive: false },
    shared,
    locks: [] as ItemLock[],
    senderId: "me",
    op: update,
  }

  it("follows canEdit across the whole role × mode × live grid", () => {
    const roles: CollabRole[] = ["viewer", "editor", "operator", "cohost"]
    const modes: EditingMode[] = ["host-only", "collaborators"]
    const liveModes: LiveEditingMode[] = ["locked", "host-approves", "free"]
    for (const role of roles)
      for (const editingMode of modes)
        for (const liveEditingMode of liveModes)
          for (const isServiceLive of [false, true])
            for (const blocked of [false, true]) {
              const policy = {
                ...base.policy,
                editingMode,
                liveEditingMode,
              }
              const dev = device(role, blocked)
              const ctx = { isServiceLive }
              const expected = {
                allow: { kind: "apply" },
                request: { kind: "request" },
                deny: { kind: "reject", reason: "not-allowed" },
              }[canEdit(policy, dev, ctx)]
              expect([
                role,
                editingMode,
                liveEditingMode,
                isServiceLive,
                blocked,
                decideRemoteOp({ ...base, policy, device: dev, ctx }),
              ]).toEqual([
                role,
                editingMode,
                liveEditingMode,
                isServiceLive,
                blocked,
                expected,
              ])
            }
  })

  it("refuses unknown devices", () => {
    expect(decideRemoteOp({ ...base, device: undefined })).toEqual({
      kind: "reject",
      reason: "not-allowed",
    })
  })

  it("only edits the shared schedule", () => {
    expect(
      decideRemoteOp({ ...base, op: { ...update, scheduleId: "other" } })
    ).toEqual({ kind: "reject", reason: "not-shared" })
    expect(decideRemoteOp({ ...base, shared: undefined })).toEqual({
      kind: "reject",
      reason: "not-shared",
    })
  })

  it("refuses to add an item id that already exists", () => {
    expect(
      decideRemoteOp({
        ...base,
        op: {
          type: "appendItem",
          scheduleId: "s",
          item: shared.items[0]!,
          at: 0,
        },
      })
    ).toEqual({ kind: "reject", reason: "invalid" })
  })

  it("refuses changes to an item someone else is editing", () => {
    expect(decideRemoteOp({ ...base, locks: [lockOnA] })).toEqual({
      kind: "reject",
      reason: "locked",
      holderName: "Ben",
    })
    // The lock holder itself may edit; moving a locked item is fine.
    expect(
      decideRemoteOp({ ...base, locks: [lockOnA], senderId: "other" })
    ).toEqual({ kind: "apply" })
    expect(
      decideRemoteOp({
        ...base,
        locks: [lockOnA],
        op: {
          type: "moveItem",
          scheduleId: "s",
          itemId: "a",
          beforeItemId: null,
          at: 0,
        },
      })
    ).toEqual({ kind: "apply" })
  })

  it("checks permission before revealing anything about the schedule", () => {
    expect(
      decideRemoteOp({
        ...base,
        device: device("viewer"),
        locks: [lockOnA],
        op: { ...update, scheduleId: "other" },
      })
    ).toEqual({ kind: "reject", reason: "not-allowed" })
  })

  it("sends a live edit for approval under host-approves, unless it's locked", () => {
    const policy = { ...base.policy, liveEditingMode: "host-approves" as const }
    const ctx = { isServiceLive: true }
    expect(decideRemoteOp({ ...base, policy, ctx })).toEqual({
      kind: "request",
    })
    expect(
      decideRemoteOp({ ...base, policy, ctx, locks: [lockOnA] })
    ).toMatchObject({ kind: "reject", reason: "locked" })
  })
})

describe("summarizeOp", () => {
  it("describes edits by item label", () => {
    expect(
      summarizeOp(
        { type: "removeItems", scheduleId: "s", itemIds: ["b", "a"], at: 0 },
        shared
      )
    ).toEqual({ action: "removeItems", itemLabel: "Sermon", count: 2 })
    expect(
      summarizeOp(
        {
          type: "appendItem",
          scheduleId: "s",
          item: { id: "n", type: "header", label: "Offering", order: 0 },
          at: 0,
        },
        shared
      )
    ).toEqual({ action: "appendItem", itemLabel: "Offering", count: 1 })
    expect(
      summarizeOp(
        {
          type: "updateItem",
          scheduleId: "s",
          itemId: "gone",
          patch: {},
          at: 0,
        },
        shared
      )
    ).toEqual({ action: "updateItem", itemLabel: null, count: 1 })
    expect(
      summarizeOp(
        { type: "renameSchedule", scheduleId: "s", name: "Evening", at: 0 },
        shared
      )
    ).toEqual({ action: "renameSchedule", itemLabel: "Evening", count: 0 })
  })
})

describe("opProblem", () => {
  it("re-checks an approved edit against the schedule as it is now", () => {
    const op: ScheduleOp = {
      type: "appendItem",
      scheduleId: "s",
      item: { id: "n", type: "header", label: "N", order: 0 },
      at: 0,
    }
    expect(opProblem(op, shared)).toBeNull()
    expect(opProblem(op, undefined)).toBe("not-shared")
    expect(opProblem(op, { ...shared, id: "other" })).toBe("not-shared")
    expect(
      opProblem(op, { ...shared, items: [...shared.items, { ...op.item }] })
    ).toBe("invalid")
    expect(opProblem({ type: "deleteSchedule", scheduleId: "s" }, shared)).toBe(
      "invalid"
    )
  })
})
