import { describe, expect, it } from "vitest"

import type {
  CollabPolicy,
  CollabRole,
  DeviceRecord,
  GoLiveRule,
} from "@/types/collab"
import type { ScheduleItem, ServiceSchedule } from "@/types/schedule"

import {
  canEdit,
  canEditUnder,
  editingRulesFor,
  canJoin,
  categoryForItem,
  clampApprovalTimeout,
  createDefaultPolicy,
  decideGoLive,
  DEFAULT_GO_LIVE,
  generateJoinCode,
  GO_LIVE_CATEGORIES,
  isExcludedForService,
  isValidJoinCode,
  MAX_APPROVAL_TIMEOUT_S,
  MIN_APPROVAL_TIMEOUT_S,
  setExcludedForService,
  timeoutDecision,
  type JoinRequest,
} from "./policy"

const ROLES: CollabRole[] = ["viewer", "editor", "operator", "cohost"]
const RULES: GoLiveRule[] = ["allowed", "approval", "blocked"]

function device(overrides: Partial<DeviceRecord> = {}): DeviceRecord {
  return {
    deviceId: "dev-1",
    name: "Media PC",
    userName: "Ada",
    role: "operator",
    urgentPush: false,
    blocked: false,
    lastSeenAt: null,
    ...overrides,
  }
}

function policy(overrides: Partial<CollabPolicy> = {}): CollabPolicy {
  return { ...createDefaultPolicy("123456"), ...overrides }
}

function schedule(overrides: Partial<ServiceSchedule> = {}): ServiceSchedule {
  return {
    id: "sch-1",
    name: "Sunday",
    createdAt: 0,
    updatedAt: 0,
    items: [],
    ...overrides,
  }
}

describe("generateJoinCode", () => {
  it("produces six digits", () => {
    for (let i = 0; i < 50; i++) {
      expect(isValidJoinCode(generateJoinCode())).toBe(true)
    }
  })

  it("discards biased bytes (>= 250) instead of folding them into digits", () => {
    const batches = [
      Uint8Array.from([250, 251, 255, 1, 2, 3]),
      Uint8Array.from([4, 5, 6, 7, 8, 9]),
    ]
    let call = 0
    const code = generateJoinCode(() => batches[call++]!)
    expect(code).toBe("123456")
  })

  it("maps bytes to digits by modulo 10", () => {
    const code = generateJoinCode(() =>
      Uint8Array.from([10, 21, 32, 43, 54, 249])
    )
    expect(code).toBe("012349")
  })
})

describe("isValidJoinCode", () => {
  it.each([
    ["123456", true],
    ["000000", true],
    ["12345", false],
    ["1234567", false],
    ["12a456", false],
    [" 123456", false],
    ["", false],
  ])("%j -> %s", (code, ok) => {
    expect(isValidJoinCode(code)).toBe(ok)
  })
})

describe("clampApprovalTimeout", () => {
  it("keeps values in range and rounds them", () => {
    expect(clampApprovalTimeout(15)).toBe(15)
    expect(clampApprovalTimeout(14.6)).toBe(15)
  })

  it("clamps to the bounds", () => {
    expect(clampApprovalTimeout(0)).toBe(MIN_APPROVAL_TIMEOUT_S)
    expect(clampApprovalTimeout(-10)).toBe(MIN_APPROVAL_TIMEOUT_S)
    expect(clampApprovalTimeout(10_000)).toBe(MAX_APPROVAL_TIMEOUT_S)
  })

  it("falls back to the default for non-finite input", () => {
    expect(clampApprovalTimeout(Number.NaN)).toBe(15)
    expect(clampApprovalTimeout(Number.POSITIVE_INFINITY)).toBe(15)
  })
})

describe("createDefaultPolicy", () => {
  it("starts with the host in charge and scripture never blocked", () => {
    const p = createDefaultPolicy("654321")
    expect(p.joinCode).toBe("654321")
    expect(p.goLive.scripture).toBe("allowed")
    expect(p.goLive.clear).toBe("allowed")
    expect(p.goLive.media).toBe("blocked")
    expect(p.liveEditingMode).toBe("locked")
    expect(p.requireApprovalForNewDevices).toBe(true)
    expect(p.urgentPushEnabled).toBe(false)
    expect(p.approvalTimeout).toEqual({ seconds: 15, onTimeout: "deny" })
    expect(p.devices).toEqual([])
  })

  it("covers every category and copies the defaults (no shared reference)", () => {
    const p = createDefaultPolicy("654321")
    expect(Object.keys(p.goLive).sort()).toEqual([...GO_LIVE_CATEGORIES].sort())
    p.goLive.scripture = "blocked"
    expect(DEFAULT_GO_LIVE.scripture).toBe("allowed")
  })
})

describe("categoryForItem", () => {
  it.each([
    ["scripture", "scripture"],
    ["song", "song"],
    ["slide", "slide"],
    ["lexicon", "lexicon"],
    ["media", "media"],
    ["web", "web"],
    ["header", null],
  ] as const)("%s -> %s", (type, expected) => {
    const item = { id: "i", type, label: "", order: 0 } as ScheduleItem
    expect(categoryForItem(item)).toBe(expected)
  })
})

describe("decideGoLive", () => {
  /**
   * The rules restated as a spec table, independent of the implementation's
   * control flow, then checked across every combination.
   */
  function expected(
    role: CollabRole,
    rule: GoLiveRule,
    urgentEnabled: boolean,
    deviceUrgent: boolean,
    blocked: boolean
  ) {
    if (blocked) return "deny"
    if (role === "cohost") return "allow"
    if (role === "viewer" || role === "editor") return "deny"
    if (rule === "blocked") return "deny"
    if (rule === "allowed") return "allow"
    return urgentEnabled && deviceUrgent ? "urgent" : "request"
  }

  const grid = ROLES.flatMap((role) =>
    RULES.flatMap((rule) =>
      [false, true].flatMap((urgentEnabled) =>
        [false, true].flatMap((deviceUrgent) =>
          [false, true].map((blocked) => ({
            role,
            rule,
            urgentEnabled,
            deviceUrgent,
            blocked,
          }))
        )
      )
    )
  )

  it.each(GO_LIVE_CATEGORIES)(
    "matches the spec for every combination (%s)",
    (category) => {
      for (const c of grid) {
        const p = policy({
          urgentPushEnabled: c.urgentEnabled,
          goLive: { ...DEFAULT_GO_LIVE, [category]: c.rule },
        })
        const d = device({
          role: c.role,
          urgentPush: c.deviceUrgent,
          blocked: c.blocked,
        })
        expect({ ...c, decision: decideGoLive(p, d, category) }).toEqual({
          ...c,
          decision: expected(
            c.role,
            c.rule,
            c.urgentEnabled,
            c.deviceUrgent,
            c.blocked
          ),
        })
      }
    }
  )

  it("lets an operator push an important verse straight out by default", () => {
    expect(decideGoLive(policy(), device(), "scripture")).toBe("allow")
  })

  it("never lets urgent push override 'Not allowed'", () => {
    const p = policy({ urgentPushEnabled: true })
    const d = device({ urgentPush: true })
    expect(p.goLive.media).toBe("blocked")
    expect(decideGoLive(p, d, "media")).toBe("deny")
  })

  it("needs both the master switch and the device flag for urgent push", () => {
    const d = device({ urgentPush: true })
    expect(decideGoLive(policy({ urgentPushEnabled: false }), d, "song")).toBe(
      "request"
    )
    expect(
      decideGoLive(policy({ urgentPushEnabled: true }), device(), "song")
    ).toBe("request")
    expect(decideGoLive(policy({ urgentPushEnabled: true }), d, "song")).toBe(
      "urgent"
    )
  })

  it("refuses a blocked co-host", () => {
    const d = device({ role: "cohost", blocked: true })
    expect(decideGoLive(policy(), d, "scripture")).toBe("deny")
  })
})

describe("canEdit", () => {
  const EDITING = ["host-only", "collaborators"] as const
  const LIVE = ["locked", "host-approves", "free"] as const

  function expected(
    role: CollabRole,
    editingMode: (typeof EDITING)[number],
    liveEditingMode: (typeof LIVE)[number],
    isServiceLive: boolean,
    blocked: boolean
  ) {
    if (blocked) return "deny"
    if (role === "cohost") return "allow"
    if (editingMode === "host-only" || role === "viewer") return "deny"
    if (!isServiceLive) return "allow"
    return { locked: "deny", "host-approves": "request", free: "allow" }[
      liveEditingMode
    ]
  }

  it("matches the spec for every combination", () => {
    for (const role of ROLES)
      for (const editingMode of EDITING)
        for (const liveEditingMode of LIVE)
          for (const isServiceLive of [false, true])
            for (const blocked of [false, true]) {
              const decision = canEdit(
                policy({ editingMode, liveEditingMode }),
                device({ role, blocked }),
                { isServiceLive }
              )
              const c = {
                role,
                editingMode,
                liveEditingMode,
                isServiceLive,
                blocked,
              }
              expect({ ...c, decision }).toEqual({
                ...c,
                decision: expected(
                  role,
                  editingMode,
                  liveEditingMode,
                  isServiceLive,
                  blocked
                ),
              })
            }
  })

  it("lets operators and editors edit before the service by default", () => {
    for (const role of ["editor", "operator"] as const) {
      expect(
        canEdit(policy(), device({ role }), { isServiceLive: false })
      ).toBe("allow")
    }
  })

  it("locks the schedule during the service by default", () => {
    expect(canEdit(policy(), device(), { isServiceLive: true })).toBe("deny")
  })
})

describe("timeoutDecision", () => {
  it("follows the host's choice", () => {
    expect(
      timeoutDecision(
        policy({ approvalTimeout: { seconds: 15, onTimeout: "deny" } })
      )
    ).toBe("deny")
    expect(
      timeoutDecision(
        policy({ approvalTimeout: { seconds: 15, onTimeout: "approve" } })
      )
    ).toBe("allow")
  })
})

describe("per-service exclusions", () => {
  it("treats a missing list or schedule as nobody excluded", () => {
    expect(isExcludedForService(schedule(), "dev-1")).toBe(false)
    expect(isExcludedForService(null, "dev-1")).toBe(false)
    expect(isExcludedForService(undefined, "dev-1")).toBe(false)
  })

  it("adds and removes a device", () => {
    const excluded = setExcludedForService(schedule(), "dev-1", true)
    expect(excluded.excludedDeviceIds).toEqual(["dev-1"])
    expect(isExcludedForService(excluded, "dev-1")).toBe(true)
    expect(isExcludedForService(excluded, "dev-2")).toBe(false)

    const restored = setExcludedForService(excluded, "dev-1", false)
    expect(restored.excludedDeviceIds).toEqual([])
    expect(isExcludedForService(restored, "dev-1")).toBe(false)
  })

  it("returns the same object when nothing changes", () => {
    const s = schedule({ excludedDeviceIds: ["dev-1"] })
    expect(setExcludedForService(s, "dev-1", true)).toBe(s)
    expect(setExcludedForService(s, "dev-2", false)).toBe(s)
  })

  it("never mutates the input", () => {
    const s = schedule({ excludedDeviceIds: ["dev-1"] })
    setExcludedForService(s, "dev-2", true)
    setExcludedForService(s, "dev-1", false)
    expect(s.excludedDeviceIds).toEqual(["dev-1"])
  })
})

describe("canJoin", () => {
  function request(overrides: Partial<JoinRequest> = {}): JoinRequest {
    return {
      deviceId: "dev-1",
      licence: { valid: true, hasCollaboration: true, teamOrgId: "org-1" },
      hostOrgId: "org-1",
      activeSchedule: schedule(),
      ...overrides,
    }
  }
  const known = policy({ devices: [device()] })

  it("accepts a known team device without approval", () => {
    expect(canJoin(known, request())).toEqual({
      ok: true,
      needsApproval: false,
    })
  })

  it("asks for approval for a new device when the host requires it", () => {
    expect(canJoin(policy(), request())).toEqual({
      ok: true,
      needsApproval: true,
    })
    expect(
      canJoin(policy({ requireApprovalForNewDevices: false }), request())
    ).toEqual({ ok: true, needsApproval: false })
  })

  it("accepts an individual licence on any host", () => {
    const licence = { valid: true, hasCollaboration: true, teamOrgId: null }
    expect(canJoin(known, request({ licence })).ok).toBe(true)
    expect(canJoin(known, request({ licence, hostOrgId: null })).ok).toBe(true)
  })

  it("refuses a seat from a different team", () => {
    expect(
      canJoin(
        known,
        request({
          licence: { valid: true, hasCollaboration: true, teamOrgId: "org-2" },
        })
      )
    ).toEqual({ ok: false, reason: "different-team" })
  })

  it("refuses a team seat when the host is on an individual licence", () => {
    expect(canJoin(known, request({ hostOrgId: null }))).toEqual({
      ok: false,
      reason: "different-team",
    })
  })

  it("refuses an invalid licence or one without collaboration", () => {
    expect(
      canJoin(
        known,
        request({
          licence: { valid: false, hasCollaboration: true, teamOrgId: "org-1" },
        })
      )
    ).toEqual({ ok: false, reason: "no-licence" })
    expect(
      canJoin(
        known,
        request({
          licence: { valid: true, hasCollaboration: false, teamOrgId: "org-1" },
        })
      )
    ).toEqual({ ok: false, reason: "no-collaboration-feature" })
  })

  it("refuses a device removed for the active service only", () => {
    const sunday = schedule({ excludedDeviceIds: ["dev-1"] })
    expect(canJoin(known, request({ activeSchedule: sunday }))).toEqual({
      ok: false,
      reason: "excluded-for-service",
    })
    expect(
      canJoin(known, request({ activeSchedule: schedule({ id: "sch-2" }) }))
    ).toEqual({ ok: true, needsApproval: false })
  })

  it("refuses a blocked device before looking at its licence", () => {
    const p = policy({ devices: [device({ blocked: true })] })
    expect(
      canJoin(
        p,
        request({
          licence: { valid: false, hasCollaboration: false, teamOrgId: null },
        })
      )
    ).toEqual({ ok: false, reason: "blocked" })
  })
})

describe("canEditUnder", () => {
  it("agrees with canEdit for every role, mode and live state", () => {
    const roles = ["viewer", "editor", "operator", "cohost"] as const
    const modes = ["host-only", "collaborators"] as const
    const liveModes = ["locked", "host-approves", "free"] as const
    for (const role of roles)
      for (const editingMode of modes)
        for (const liveEditingMode of liveModes)
          for (const isServiceLive of [false, true]) {
            const policy = {
              ...createDefaultPolicy("123456"),
              editingMode,
              liveEditingMode,
            }
            const device = {
              deviceId: "d",
              name: "d",
              userName: null,
              role,
              urgentPush: false,
              blocked: false,
              lastSeenAt: null,
            }
            const ctx = { isServiceLive }
            expect(canEditUnder(role, editingRulesFor(policy, ctx))).toBe(
              canEdit(policy, device, ctx)
            )
          }
  })
})
