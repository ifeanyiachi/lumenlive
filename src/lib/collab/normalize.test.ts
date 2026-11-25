import { describe, expect, it } from "vitest"

import { normalizePolicy } from "./normalize"
import { createDefaultPolicy } from "./policy"

const defaults = createDefaultPolicy("111111")

describe("normalizePolicy", () => {
  it.each([undefined, null, 42, "x", []])(
    "returns the defaults for a non-object (%j)",
    (raw) => {
      expect(normalizePolicy(raw, defaults)).toEqual(defaults)
    }
  )

  it("round-trips a valid policy unchanged", () => {
    const policy = {
      ...createDefaultPolicy("222222"),
      sessionName: "Main Hall",
      discoverable: false,
      editingMode: "host-only" as const,
      liveEditingMode: "free" as const,
      urgentPushEnabled: true,
      approvalTimeout: { seconds: 30, onTimeout: "approve" as const },
      devices: [
        {
          deviceId: "a",
          name: "Laptop",
          userName: "Ada",
          role: "cohost" as const,
          urgentPush: true,
          blocked: false,
          lastSeenAt: 5,
        },
      ],
    }
    expect(normalizePolicy(structuredClone(policy), defaults)).toEqual(policy)
  })

  it("fills missing fields from the defaults (older file)", () => {
    const p = normalizePolicy({ sessionName: "Old" }, defaults)
    expect(p).toEqual({ ...defaults, sessionName: "Old" })
  })

  it("replaces malformed values field by field", () => {
    const p = normalizePolicy(
      {
        joinCode: "12ab56",
        discoverable: "yes",
        editingMode: "everyone",
        liveEditingMode: 3,
        goLive: { scripture: "maybe", media: "allowed", unknown: "allowed" },
        approvalTimeout: { seconds: 9999, onTimeout: "explode" },
      },
      defaults
    )
    expect(p.joinCode).toBe("111111")
    expect(p.discoverable).toBe(defaults.discoverable)
    expect(p.editingMode).toBe(defaults.editingMode)
    expect(p.liveEditingMode).toBe(defaults.liveEditingMode)
    expect(p.goLive.scripture).toBe(defaults.goLive.scripture)
    expect(p.goLive.media).toBe("allowed")
    expect(p.goLive).not.toHaveProperty("unknown")
    expect(p.approvalTimeout).toEqual({ seconds: 120, onTimeout: "deny" })
  })

  it("drops invalid devices and keeps the first of any duplicate", () => {
    const p = normalizePolicy(
      {
        devices: [
          { deviceId: "a", role: "viewer" },
          { deviceId: "" },
          { name: "no id" },
          "junk",
          { deviceId: "a", role: "cohost" },
          { deviceId: "b", role: "superuser", lastSeenAt: "yesterday" },
        ],
      },
      defaults
    )
    expect(p.devices).toEqual([
      {
        deviceId: "a",
        name: "",
        userName: null,
        role: "viewer",
        urgentPush: false,
        blocked: false,
        lastSeenAt: null,
      },
      {
        deviceId: "b",
        name: "",
        userName: null,
        role: "operator",
        urgentPush: false,
        blocked: false,
        lastSeenAt: null,
      },
    ])
  })
})
