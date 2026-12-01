import { describe, expect, it } from "vitest"

import type { CollabPolicy, CollabRole, DeviceRecord } from "@/types/collab"
import type { AdminAction, EditRequest } from "@/types/collab-session"
import type { ServiceSchedule } from "@/types/schedule"

import {
  authorizeAdminAction,
  buildAdminState,
  canManageDevice,
  COHOST_ASSIGNABLE_ROLES,
  parseAdminAction,
} from "./admin"
import { markDeviceSeen } from "./devices"
import { createDefaultPolicy } from "./policy"

function device(id: string, overrides: Partial<DeviceRecord> = {}) {
  return {
    deviceId: id,
    name: id,
    userName: null,
    role: "operator" as CollabRole,
    urgentPush: false,
    blocked: false,
    lastSeenAt: null,
    ...overrides,
  }
}

function policy(...devices: DeviceRecord[]): CollabPolicy {
  return { ...createDefaultPolicy("123456"), devices }
}

const cohost = device("co", { role: "cohost" })
const other = device("other-cohost", { role: "cohost" })
const op = device("op")
const p = policy(cohost, other, op, device("viewer", { role: "viewer" }))

describe("parseAdminAction", () => {
  it.each([
    [
      { type: "approve", connId: "c" },
      { type: "approve", connId: "c" },
    ],
    [
      { type: "decline", connId: "c" },
      { type: "decline", connId: "c" },
    ],
    [
      { type: "setRole", deviceId: "d", role: "viewer" },
      { type: "setRole", deviceId: "d", role: "viewer" },
    ],
    [
      { type: "setBlocked", deviceId: "d", blocked: true },
      { type: "setBlocked", deviceId: "d", blocked: true },
    ],
    [
      { type: "setExcluded", deviceId: "d", excluded: false, extra: 1 },
      { type: "setExcluded", deviceId: "d", excluded: false },
    ],
    [
      { type: "approveEdit", requestId: "r" },
      { type: "approveEdit", requestId: "r" },
    ],
    [
      { type: "declineEdit", requestId: "r" },
      { type: "declineEdit", requestId: "r" },
    ],
  ])("accepts %j", (raw, expected) => {
    expect(parseAdminAction(raw)).toEqual(expected)
  })

  it.each([
    null,
    "approve",
    [],
    { type: "approve" },
    { type: "approve", connId: "" },
    { type: "setRole", deviceId: "d", role: "admin" },
    { type: "setBlocked", deviceId: "d", blocked: "yes" },
    { type: "setExcluded", excluded: true },
    { type: "approveEdit" },
    { type: "declineEdit", requestId: 5 },
    { type: "deleteEverything" },
  ])("rejects %j", (raw) => {
    expect(parseAdminAction(raw)).toBeNull()
  })
})

describe("canManageDevice", () => {
  it("lets a co-host manage non-co-host devices other than itself", () => {
    expect(canManageDevice(cohost, op)).toBe(true)
    expect(canManageDevice(cohost, cohost)).toBe(false)
    expect(canManageDevice(cohost, other)).toBe(false)
    expect(canManageDevice(cohost, undefined)).toBe(false)
  })

  it("gives nothing to non-co-hosts or a blocked co-host", () => {
    expect(canManageDevice(op, device("x"))).toBe(false)
    expect(canManageDevice(undefined, op)).toBe(false)
    expect(
      canManageDevice(device("b", { role: "cohost", blocked: true }), op)
    ).toBe(false)
  })
})

describe("authorizeAdminAction", () => {
  const ok = { ok: true }

  it("lets a co-host answer join requests", () => {
    expect(
      authorizeAdminAction(p, "co", { type: "approve", connId: "x" })
    ).toEqual(ok)
    expect(
      authorizeAdminAction(p, "co", { type: "decline", connId: "x" })
    ).toEqual(ok)
  })

  it("lets a co-host answer edit requests", () => {
    expect(
      authorizeAdminAction(p, "co", { type: "approveEdit", requestId: "r" })
    ).toEqual(ok)
    expect(
      authorizeAdminAction(p, "co", { type: "declineEdit", requestId: "r" })
    ).toEqual(ok)
  })

  it("refuses everything from devices that aren't co-hosts", () => {
    for (const actor of ["op", "viewer", "unknown"]) {
      expect(
        authorizeAdminAction(p, actor, { type: "approve", connId: "x" })
      ).toEqual({ ok: false, reason: "not-cohost" })
      expect(
        authorizeAdminAction(p, actor, { type: "approveEdit", requestId: "r" })
      ).toEqual({ ok: false, reason: "not-cohost" })
    }
  })

  it("lets a co-host assign every role except co-host", () => {
    for (const role of ["viewer", "editor", "operator", "cohost"] as const) {
      const result = authorizeAdminAction(p, "co", {
        type: "setRole",
        deviceId: "op",
        role,
      })
      expect([role, result.ok]).toEqual([
        role,
        COHOST_ASSIGNABLE_ROLES.includes(role),
      ])
    }
  })

  it("protects co-hosts (including itself) from co-host changes", () => {
    const actions: AdminAction[] = [
      { type: "setRole", deviceId: "other-cohost", role: "viewer" },
      { type: "setBlocked", deviceId: "other-cohost", blocked: true },
      { type: "setExcluded", deviceId: "co", excluded: true },
      { type: "setBlocked", deviceId: "missing", blocked: true },
    ]
    for (const action of actions) {
      expect(authorizeAdminAction(p, "co", action)).toEqual({
        ok: false,
        reason: "not-manageable",
      })
    }
  })
})

describe("buildAdminState", () => {
  const sunday: ServiceSchedule = {
    id: "s",
    name: "Sunday",
    createdAt: 0,
    updatedAt: 0,
    items: [],
    excludedDeviceIds: ["viewer"],
  }

  it("describes approvals and devices from the co-host's point of view", () => {
    const state = buildAdminState(
      p,
      [
        { deviceId: "op", status: "accepted" },
        { deviceId: "viewer", status: "pending" },
      ],
      [
        {
          connId: "c9",
          deviceId: "new",
          deviceName: "New PC",
          userName: "Tunde",
          remoteIp: "10.0.0.9",
          licence: {
            valid: true,
            reason: "ok",
            tier: "pro",
            features: [],
            teamOrgId: null,
          },
        },
      ],
      sunday,
      "co"
    )
    expect(state.serviceName).toBe("Sunday")
    expect(state.approvals).toEqual([
      { connId: "c9", deviceName: "New PC", userName: "Tunde" },
    ])
    const byId = Object.fromEntries(state.devices.map((d) => [d.deviceId, d]))
    expect(byId.op).toMatchObject({ connected: true, manageable: true })
    expect(byId.viewer).toMatchObject({
      connected: false,
      excluded: true,
      manageable: true,
    })
    expect(byId.co!.manageable).toBe(false)
    expect(byId["other-cohost"]!.manageable).toBe(false)
    expect(state.editRequests).toEqual([])
  })

  it("lists other people's edit requests without the ops", () => {
    const request = (requestId: string, deviceId: string): EditRequest => ({
      requestId,
      connId: `conn-${deviceId}`,
      deviceId,
      clientId: `client-${deviceId}`,
      name: deviceId,
      op: {
        type: "removeItems",
        scheduleId: "s",
        itemIds: ["x"],
        at: 1,
      },
      summary: { action: "removeItems", itemLabel: "X", count: 1 },
      createdAt: 0,
      expiresAt: 15_000,
    })
    const state = buildAdminState(p, [], [], sunday, "co", [
      request("r1", "op"),
      request("r2", "co"),
    ])
    expect(state.editRequests).toEqual([
      {
        requestId: "r1",
        name: "op",
        summary: { action: "removeItems", itemLabel: "X", count: 1 },
        expiresAt: 15_000,
      },
    ])
  })
})

describe("markDeviceSeen", () => {
  it("updates only last-seen, and only for known devices", () => {
    const start = policy(op)
    const next = markDeviceSeen(start, "op", 42)
    expect(next.devices[0]).toEqual({ ...op, lastSeenAt: 42 })
    expect(markDeviceSeen(next, "op", 42)).toBe(next)
    expect(markDeviceSeen(start, "missing", 42)).toBe(start)
  })
})
