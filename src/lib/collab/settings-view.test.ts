import { describe, expect, it } from "vitest"

import type { DeviceRecord } from "@/types/collab"

import {
  collabView,
  deviceInitials,
  formatJoinCode,
  joinCodeInput,
  orderDevicesForList,
} from "./settings-view"

function device(id: string, overrides: Partial<DeviceRecord> = {}) {
  return {
    deviceId: id,
    name: id,
    userName: null,
    role: "viewer" as const,
    urgentPush: false,
    blocked: false,
    lastSeenAt: null,
    ...overrides,
  }
}

describe("collabView", () => {
  it("shows the start screen while idle and nothing is picked", () => {
    expect(
      collabView({ hosting: false, clientActive: false, choice: null })
    ).toBe("start")
  })

  it("follows the user's pick while idle", () => {
    expect(
      collabView({ hosting: false, clientActive: false, choice: "host" })
    ).toBe("host")
    expect(
      collabView({ hosting: false, clientActive: false, choice: "join" })
    ).toBe("join")
  })

  it("lets live state override the pick", () => {
    expect(
      collabView({ hosting: true, clientActive: false, choice: "join" })
    ).toBe("host")
    expect(
      collabView({ hosting: false, clientActive: true, choice: "host" })
    ).toBe("join")
    expect(
      collabView({ hosting: false, clientActive: true, choice: null })
    ).toBe("join")
  })
})

describe("formatJoinCode", () => {
  it("splits a six-digit code in half", () => {
    expect(formatJoinCode("482913")).toBe("482 913")
  })

  it("matches the old inline slice(0, 3) + slice(3) format", () => {
    for (const code of ["000000", "123456", "999999"]) {
      expect(formatJoinCode(code)).toBe(`${code.slice(0, 3)} ${code.slice(3)}`)
    }
  })

  it("leaves short codes alone", () => {
    expect(formatJoinCode("")).toBe("")
    expect(formatJoinCode("12")).toBe("12")
  })
})

describe("joinCodeInput", () => {
  it("keeps digits only", () => {
    expect(joinCodeInput("482 913")).toBe("482913")
    expect(joinCodeInput("482-913")).toBe("482913")
    expect(joinCodeInput("ab4c")).toBe("4")
  })

  it("caps the length at six digits", () => {
    expect(joinCodeInput("1234567890")).toBe("123456")
  })
})

describe("orderDevicesForList", () => {
  it("puts connected devices first and blocked devices last", () => {
    const devices = [
      device("blocked", { blocked: true }),
      device("offline"),
      device("online"),
    ]
    expect(orderDevicesForList(devices, new Set(["online"]))).toEqual([
      "online",
      "offline",
      "blocked",
    ])
  })

  it("keeps the stored order within each group", () => {
    const devices = [device("a"), device("b"), device("c"), device("d")]
    expect(orderDevicesForList(devices, new Set(["c", "a"]))).toEqual([
      "a",
      "c",
      "b",
      "d",
    ])
  })

  it("treats a blocked device as blocked even if it's in the connected set", () => {
    const devices = [device("x", { blocked: true }), device("y")]
    expect(orderDevicesForList(devices, new Set(["x"]))).toEqual(["y", "x"])
  })
})

describe("deviceInitials", () => {
  it("prefers the user's name", () => {
    expect(deviceInitials("Lobby iPad", "Grace Okafor")).toBe("GO")
  })

  it("falls back to the device name", () => {
    expect(deviceInitials("Sound desk PC", null)).toBe("SD")
    expect(deviceInitials("Laptop", "  ")).toBe("L")
  })

  it("never returns an empty string", () => {
    expect(deviceInitials("", null)).toBe("?")
  })
})
