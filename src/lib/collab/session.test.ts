import { describe, expect, it } from "vitest"

import type { CollabPolicy, DeviceRecord } from "@/types/collab"
import type { ServiceSchedule } from "@/types/schedule"

import { createDefaultPolicy } from "./policy"
import {
  buildLiveState,
  buildSnapshot,
  joinLicenceFromWire,
  licenceHasCollaboration,
  liveIndices,
  peersToRemove,
  resolutionFor,
  roleChanges,
} from "./session"

function device(id: string, overrides: Partial<DeviceRecord> = {}) {
  return {
    deviceId: id,
    name: id,
    userName: null,
    role: "operator" as const,
    urgentPush: false,
    blocked: false,
    lastSeenAt: null,
    ...overrides,
  }
}

function policy(devices: DeviceRecord[] = []): CollabPolicy {
  return { ...createDefaultPolicy("123456"), devices }
}

const schedule: ServiceSchedule = {
  id: "sunday",
  name: "Sunday",
  createdAt: 0,
  updatedAt: 0,
  items: [
    { id: "a", type: "header", label: "A", order: 0 },
    { id: "b", type: "header", label: "B", order: 1 },
  ],
  excludedDeviceIds: ["dev-x"],
  collab: { hostId: "other", hostName: "Other", state: "copied" },
}

describe("licenceHasCollaboration", () => {
  const paid = { valid: true, tier: "pro", features: [] as string[] }

  it("requires the feature in release builds", () => {
    expect(licenceHasCollaboration(paid, false)).toBe(false)
    expect(
      licenceHasCollaboration({ ...paid, features: ["collaboration"] }, false)
    ).toBe(true)
  })

  it("lets dev builds treat any valid paid licence as having it", () => {
    expect(licenceHasCollaboration(paid, true)).toBe(true)
    expect(licenceHasCollaboration({ ...paid, tier: "free" }, true)).toBe(false)
    expect(licenceHasCollaboration({ ...paid, tier: null }, true)).toBe(false)
  })

  it("never accepts an invalid licence", () => {
    expect(
      licenceHasCollaboration(
        { valid: false, tier: "pro", features: ["collaboration"] },
        true
      )
    ).toBe(false)
  })

  it("maps the wire licence for the join rules", () => {
    expect(
      joinLicenceFromWire(
        {
          valid: true,
          reason: "ok",
          tier: "pro",
          features: ["collaboration"],
          teamOrgId: null,
        },
        false
      )
    ).toEqual({ valid: true, hasCollaboration: true, teamOrgId: null })
  })
})

describe("resolutionFor", () => {
  it("refuses, holds for approval, or accepts with the device's role", () => {
    const p = policy([device("known", { role: "viewer" })])
    expect(resolutionFor({ ok: false, reason: "blocked" }, p, "known")).toEqual(
      { kind: "refuse", reason: "blocked" }
    )
    expect(resolutionFor({ ok: true, needsApproval: true }, p, "new")).toEqual({
      kind: "pending",
    })
    expect(
      resolutionFor({ ok: true, needsApproval: false }, p, "known")
    ).toEqual({ kind: "accept", role: "viewer" })
    expect(
      resolutionFor({ ok: true, needsApproval: false }, p, "unknown")
    ).toEqual({ kind: "accept", role: "operator" })
  })
})

describe("buildSnapshot / buildLiveState / liveIndices", () => {
  it("strips host-only data from the shared schedule", () => {
    const snap = buildSnapshot(schedule)
    expect(snap.schedule).not.toHaveProperty("excludedDeviceIds")
    expect(snap.schedule).not.toHaveProperty("collab")
    expect(snap.schedule!.items).toBe(schedule.items)
    expect(buildSnapshot(undefined)).toEqual({ schedule: null })
  })

  it("addresses the live item by id", () => {
    expect(buildLiveState(schedule, 1, 3)).toEqual({
      scheduleId: "sunday",
      itemId: "b",
      slideIndex: 3,
    })
    expect(buildLiveState(schedule, null, 3)).toEqual({
      scheduleId: "sunday",
      itemId: null,
      slideIndex: null,
    })
    expect(buildLiveState(undefined, 0, 0)).toEqual({
      scheduleId: null,
      itemId: null,
      slideIndex: null,
    })
  })

  it("finds the live item in the collaborator's copy", () => {
    const live = { scheduleId: "sunday", itemId: "b", slideIndex: 2 }
    expect(liveIndices(schedule, live)).toEqual({ itemIndex: 1, slideIndex: 2 })
    expect(liveIndices(schedule, { ...live, itemId: "gone" })).toBeNull()
    expect(liveIndices(schedule, { ...live, itemId: null })).toBeNull()
    expect(liveIndices(undefined, live)).toBeNull()
  })
})

describe("peersToRemove / roleChanges", () => {
  const peers = [
    {
      connId: "c1",
      deviceId: "ok",
      status: "accepted" as const,
      role: "operator",
    },
    {
      connId: "c2",
      deviceId: "blocked",
      status: "accepted" as const,
      role: "operator",
    },
    { connId: "c3", deviceId: "dev-x", status: "pending" as const, role: null },
  ]
  const p = policy([
    device("ok", { role: "viewer" }),
    device("blocked", { blocked: true }),
  ])

  it("removes blocked and excluded-for-service devices", () => {
    expect(peersToRemove(p, peers, schedule)).toEqual([
      { connId: "c2", reason: "blocked" },
      { connId: "c3", reason: "excluded-for-service" },
    ])
    expect(peersToRemove(p, peers, undefined)).toEqual([
      { connId: "c2", reason: "blocked" },
    ])
  })

  it("reports accepted peers whose role changed", () => {
    expect(roleChanges(p, peers)).toEqual([{ connId: "c1", role: "viewer" }])
  })
})
