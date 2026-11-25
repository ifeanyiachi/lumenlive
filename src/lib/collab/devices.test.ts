import { describe, expect, it } from "vitest"

import type { CollabPolicy, DeviceRecord } from "@/types/collab"

import {
  DEFAULT_DEVICE_ROLE,
  findDevice,
  forgetDevice,
  recordDeviceSeen,
  setDeviceBlocked,
  setDeviceRole,
  setDeviceUrgentPush,
} from "./devices"
import { createDefaultPolicy } from "./policy"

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

function withDevices(...devices: DeviceRecord[]): CollabPolicy {
  return { ...createDefaultPolicy("123456"), devices }
}

describe("recordDeviceSeen", () => {
  it("adds a new device with default role and no privileges", () => {
    const p = recordDeviceSeen(
      withDevices(),
      { deviceId: "a", name: "Laptop", userName: "Ada" },
      1000
    )
    expect(p.devices).toEqual([
      {
        deviceId: "a",
        name: "Laptop",
        userName: "Ada",
        role: DEFAULT_DEVICE_ROLE,
        urgentPush: false,
        blocked: false,
        lastSeenAt: 1000,
      },
    ])
  })

  it("refreshes name and last-seen but keeps the host's decisions", () => {
    const start = withDevices(
      device("a", { role: "viewer", urgentPush: true, blocked: true })
    )
    const p = recordDeviceSeen(
      start,
      { deviceId: "a", name: "Renamed", userName: "Tunde" },
      2000
    )
    expect(findDevice(p, "a")).toEqual(
      device("a", {
        name: "Renamed",
        userName: "Tunde",
        lastSeenAt: 2000,
        role: "viewer",
        urgentPush: true,
        blocked: true,
      })
    )
  })
})

describe("device edits", () => {
  const start = withDevices(device("a"), device("b"))

  it("change only the targeted device", () => {
    const p = setDeviceRole(start, "a", "cohost")
    expect(findDevice(p, "a")?.role).toBe("cohost")
    expect(findDevice(p, "b")).toBe(start.devices[1])
    expect(
      findDevice(setDeviceUrgentPush(start, "b", true), "b")?.urgentPush
    ).toBe(true)
    expect(findDevice(setDeviceBlocked(start, "b", true), "b")?.blocked).toBe(
      true
    )
  })

  it("return the same policy when nothing changes", () => {
    expect(setDeviceRole(start, "a", "operator")).toBe(start)
    expect(setDeviceUrgentPush(start, "a", false)).toBe(start)
    expect(setDeviceBlocked(start, "a", false)).toBe(start)
    expect(setDeviceRole(start, "missing", "viewer")).toBe(start)
    expect(forgetDevice(start, "missing")).toBe(start)
  })

  it("forget removes the record", () => {
    const p = forgetDevice(start, "a")
    expect(p.devices.map((d) => d.deviceId)).toEqual(["b"])
  })

  it("never mutate the input", () => {
    const snapshot = structuredClone(start)
    setDeviceRole(start, "a", "viewer")
    setDeviceBlocked(start, "a", true)
    forgetDevice(start, "b")
    recordDeviceSeen(start, { deviceId: "c", name: "c", userName: null }, 1)
    expect(start).toEqual(snapshot)
  })
})
